/**
 * mlModel.ts
 *
 * Lightweight ML model for re-ranking healing candidates.
 * Uses logistic regression trained on past healing outcomes.
 *
 * This model learns OVER TIME as more healing data accumulates.
 * Initially, it falls back to the Healenium-style scoring engine.
 * After enough training examples, it re-ranks candidates to improve accuracy.
 *
 * No external ML libraries required — pure TypeScript implementation.
 */

import * as fs from 'fs';
import * as path from 'path';
import { CandidateFeatures, featuresToArray, FEATURE_NAMES } from './featureExtractor';

/**
 * A training example: feature vector + label (1 = successful heal, 0 = failed).
 */
export interface TrainingExample {
  features: number[];
  label: number; // 1 = success, 0 = failure
}

/**
 * Serializable model state.
 */
export interface ModelState {
  version: 1;
  weights: number[];
  bias: number;
  trainingCount: number;
  learningRate: number;
  lastTrainedAt: string;
}

/**
 * Logistic regression model for candidate ranking.
 */
export class HealingMLModel {
  private weights: number[];
  private bias: number;
  private learningRate: number;
  private trainingCount: number;
  private readonly modelPath: string;
  private readonly featureCount: number;

  /** Minimum training examples before the model is used for re-ranking */
  private readonly MIN_TRAINING_THRESHOLD = 20;

  constructor(modelPath: string) {
    this.modelPath = modelPath;
    this.featureCount = FEATURE_NAMES.length;

    // Initialize with zeros (model starts with no opinion)
    this.weights = new Array(this.featureCount).fill(0);
    this.bias = 0;
    this.learningRate = 0.01;
    this.trainingCount = 0;

    // Load saved model if exists
    this.load();
  }

  /**
   * Is the model ready for predictions?
   * Returns false until enough training data has been collected.
   */
  get isReady(): boolean {
    return this.trainingCount >= this.MIN_TRAINING_THRESHOLD;
  }

  /**
   * Predict the probability that a candidate will be a successful heal.
   * Returns 0.0 to 1.0.
   */
  predict(features: CandidateFeatures): number {
    if (!this.isReady) {
      // Not enough training data — return the combined score as-is
      return features.combinedScore;
    }

    const x = featuresToArray(features);
    return this.sigmoid(this.dotProduct(x));
  }

  /**
   * Re-rank candidates using the ML model.
   * Combines the original score with the ML prediction.
   *
   * @param candidates Array of [candidateId, features] pairs
   * @returns Sorted array of [candidateId, mlScore] pairs
   */
  rerank(
    candidates: Array<{ id: string; features: CandidateFeatures; originalScore: number }>
  ): Array<{ id: string; mlScore: number }> {
    if (!this.isReady) {
      // Not enough data — keep original ranking
      return candidates.map((c) => ({
        id: c.id,
        mlScore: c.originalScore,
      }));
    }

    const ranked = candidates.map((c) => {
      const mlPrediction = this.predict(c.features);
      // Blend: 40% original score + 60% ML prediction
      const mlScore = c.originalScore * 0.4 + mlPrediction * 0.6;
      return { id: c.id, mlScore };
    });

    ranked.sort((a, b) => b.mlScore - a.mlScore);
    return ranked;
  }

  /**
   * Train the model on a single example (online learning).
   * Called after each healing attempt with the outcome.
   */
  trainOnExample(features: CandidateFeatures, success: boolean): void {
    const x = featuresToArray(features);
    const y = success ? 1 : 0;

    // Forward pass
    const predicted = this.sigmoid(this.dotProduct(x));

    // Gradient: (predicted - actual)
    const error = predicted - y;

    // Update weights using gradient descent
    for (let i = 0; i < this.weights.length; i++) {
      this.weights[i] -= this.learningRate * error * x[i];
    }
    this.bias -= this.learningRate * error;

    this.trainingCount++;

    // Decay learning rate over time (min 0.001)
    this.learningRate = Math.max(0.001, 0.01 / (1 + this.trainingCount * 0.0001));

    // Save after every example to persist across process restarts
    this.save();
  }

  /**
   * Batch train on multiple examples.
   * Useful for initial training from historical data.
   */
  trainBatch(examples: TrainingExample[], epochs: number = 5): void {
    for (let epoch = 0; epoch < epochs; epoch++) {
      // Shuffle examples each epoch
      const shuffled = [...examples].sort(() => Math.random() - 0.5);

      for (const ex of shuffled) {
        const predicted = this.sigmoid(this.dotProduct(ex.features));
        const error = predicted - ex.label;

        for (let i = 0; i < this.weights.length; i++) {
          this.weights[i] -= this.learningRate * error * ex.features[i];
        }
        this.bias -= this.learningRate * error;
      }

      this.trainingCount += examples.length;
    }

    this.save();
  }

  /**
   * Get model explainability: which features matter most.
   * Returns features sorted by absolute weight (importance).
   */
  getFeatureImportance(): Array<{ feature: string; weight: number; importance: number }> {
    return FEATURE_NAMES
      .map((name, i) => ({
        feature: name,
        weight: this.weights[i],
        importance: Math.abs(this.weights[i]),
      }))
      .sort((a, b) => b.importance - a.importance);
  }

  /**
   * Get model statistics for the dashboard.
   */
  getStats(): {
    isReady: boolean;
    trainingCount: number;
    threshold: number;
    learningRate: number;
    topFeatures: Array<{ feature: string; weight: number }>;
  } {
    const importance = this.getFeatureImportance();
    return {
      isReady: this.isReady,
      trainingCount: this.trainingCount,
      threshold: this.MIN_TRAINING_THRESHOLD,
      learningRate: this.learningRate,
      topFeatures: importance.slice(0, 5).map((f) => ({
        feature: f.feature,
        weight: Math.round(f.weight * 1000) / 1000,
      })),
    };
  }

  // ─── Internal Math ─────────────────────────────────────────────────

  private sigmoid(z: number): number {
    // Clamp to prevent overflow
    const clamped = Math.max(-500, Math.min(500, z));
    return 1 / (1 + Math.exp(-clamped));
  }

  private dotProduct(x: number[]): number {
    let sum = this.bias;
    for (let i = 0; i < Math.min(x.length, this.weights.length); i++) {
      sum += this.weights[i] * x[i];
    }
    return sum;
  }

  // ─── Persistence ──────────────────────────────────────────────────

  private load(): void {
    try {
      if (fs.existsSync(this.modelPath)) {
        const raw = fs.readFileSync(this.modelPath, 'utf-8');
        const state: ModelState = JSON.parse(raw);
        if (state.version === 1 && state.weights.length === this.featureCount) {
          this.weights = state.weights;
          this.bias = state.bias;
          this.trainingCount = state.trainingCount;
          this.learningRate = state.learningRate;
        }
      }
    } catch {
      // Start fresh on load failure
    }
  }

  save(): void {
    try {
      const dir = path.dirname(this.modelPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      const state: ModelState = {
        version: 1,
        weights: this.weights,
        bias: this.bias,
        trainingCount: this.trainingCount,
        learningRate: this.learningRate,
        lastTrainedAt: new Date().toISOString(),
      };

      fs.writeFileSync(this.modelPath, JSON.stringify(state, null, 2), 'utf-8');
    } catch {
      // Silent failure on save
    }
  }
}
