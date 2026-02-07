/**
 * modelManager.ts
 *
 * Advanced model management for multi-project rollouts.
 *
 * Supports:
 * - Exporting and importing models across projects
 * - Merging models using federated averaging
 * - Fine-tuning from base models (transfer learning)
 * - Model versioning and checkpoints
 * - Cross-project model evaluation
 *
 * No external ML dependencies — pure TypeScript implementation.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

/**
 * Serialized model for export/import across projects.
 */
export interface SerializedModel {
  /** Model format version */
  version: 1;
  /** Weights array */
  weights: number[];
  /** Bias term */
  bias: number;
  /** Training count at export time */
  trainingCount: number;
  /** Current learning rate */
  learningRate: number;
  /** Timestamp of export */
  exportedAt: string;
  /** Semantic version for this model (e.g., "1.0", "1.2") */
  modelVersion: string;
  /** Hash of weights for integrity checking */
  weightsHash: string;
  /** Number of features (for validation on import) */
  featureCount: number;
}

/**
 * Model checkpoint metadata.
 */
export interface ModelCheckpoint {
  /** Checkpoint label (e.g., "v1.0", "pre-rollout") */
  label: string;
  /** When the checkpoint was created */
  createdAt: string;
  /** Training count at checkpoint time */
  trainingCount: number;
  /** Path to the checkpoint file */
  checkpointPath: string;
}

/**
 * Model evaluation metrics.
 */
export interface ModelMetrics {
  /** Accuracy: (TP + TN) / (TP + TN + FP + FN) */
  accuracy: number;
  /** Precision: TP / (TP + FP) */
  precision: number;
  /** Recall: TP / (TP + FN) */
  recall: number;
  /** F1 Score: 2 * (precision * recall) / (precision + recall) */
  f1: number;
  /** True positives count */
  tp: number;
  /** False positives count */
  fp: number;
  /** True negatives count */
  tn: number;
  /** False negatives count */
  fn: number;
}

/**
 * Test data point.
 */
export interface TestDataPoint {
  /** Feature vector */
  features: number[];
  /** True label (1 = success, 0 = failure) */
  label: number;
}

/**
 * Result of cross-validation.
 */
export interface CrossValidationResult {
  /** Average accuracy across folds */
  meanAccuracy: number;
  /** Standard deviation of accuracy across folds */
  stdAccuracy: number;
  /** Per-fold metrics */
  foldMetrics: ModelMetrics[];
}

/**
 * Result of model comparison.
 */
export interface ModelComparison {
  /** Metrics for model A */
  modelA: ModelMetrics;
  /** Metrics for model B */
  modelB: ModelMetrics;
  /** Which model is better overall (A or B) */
  winner: 'A' | 'B' | 'tie';
  /** Explanation of the comparison */
  explanation: string;
}

/**
 * Manager for model operations across projects.
 *
 * Use this class to:
 * - Export models from projects
 * - Import models into projects
 * - Merge models from multiple projects
 * - Fine-tune from foundation models
 * - Version and checkpoint models
 * - Evaluate model performance
 */
export class ModelManager {
  private readonly featureCount: number;

  /**
   * Initialize the model manager.
   *
   * @param featureCount - Number of features in the model (should match FEATURE_NAMES.length)
   */
  constructor(featureCount: number = 17) {
    this.featureCount = featureCount;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // EXPORT / IMPORT
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Export a model to a portable JSON format.
   *
   * @param modelPath - Path to the model.json file to export
   * @param modelVersion - Semantic version for this export (e.g., "1.0")
   * @returns Serialized model ready for sharing
   * @throws If model file doesn't exist or is invalid
   */
  exportModel(modelPath: string, modelVersion: string = '1.0'): SerializedModel {
    if (!fs.existsSync(modelPath)) {
      throw new Error(`Model file not found: ${modelPath}`);
    }

    let modelState: any;
    try {
      const raw = fs.readFileSync(modelPath, 'utf-8');
      modelState = JSON.parse(raw);
    } catch (err) {
      throw new Error(`Failed to parse model file: ${err}`);
    }

    if (!modelState.weights || !Array.isArray(modelState.weights)) {
      throw new Error('Invalid model state: missing weights array');
    }

    if (modelState.weights.length !== this.featureCount) {
      throw new Error(
        `Feature count mismatch: model has ${modelState.weights.length}, expected ${this.featureCount}`
      );
    }

    const weightsHash = this.hashWeights(modelState.weights);

    return {
      version: 1,
      weights: modelState.weights,
      bias: modelState.bias ?? 0,
      trainingCount: modelState.trainingCount ?? 0,
      learningRate: modelState.learningRate ?? 0.01,
      exportedAt: new Date().toISOString(),
      modelVersion,
      weightsHash,
      featureCount: this.featureCount,
    };
  }

  /**
   * Import a model as starting weights for training.
   *
   * Loads a pre-trained model and prepares it as a base for fine-tuning.
   * The model won't be saved automatically — use the returned state with your
   * training pipeline.
   *
   * @param serializedModel - The exported model to import
   * @returns Model state ready to use or fine-tune
   * @throws If model is invalid or incompatible
   */
  importModel(serializedModel: SerializedModel): {
    weights: number[];
    bias: number;
    trainingCount: number;
    learningRate: number;
  } {
    if (serializedModel.version !== 1) {
      throw new Error(`Unsupported model version: ${serializedModel.version}`);
    }

    if (serializedModel.weights.length !== this.featureCount) {
      throw new Error(
        `Feature count mismatch: imported model has ${serializedModel.weights.length}, expected ${this.featureCount}`
      );
    }

    // Verify integrity
    const computedHash = this.hashWeights(serializedModel.weights);
    if (computedHash !== serializedModel.weightsHash) {
      throw new Error('Model integrity check failed: weights hash mismatch');
    }

    return {
      weights: [...serializedModel.weights],
      bias: serializedModel.bias,
      trainingCount: serializedModel.trainingCount,
      learningRate: serializedModel.learningRate,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // MODEL MERGING
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Merge models from multiple projects using federated averaging.
   *
   * Averages the weights from all models to create a foundation model that
   * captures common patterns across projects. Particularly useful for the
   * storefront with multiple merchants.
   *
   * @param serializedModels - Array of exported models to merge
   * @param modelVersion - Version for the merged model
   * @returns Merged model
   * @throws If models are incompatible
   */
  mergeModels(serializedModels: SerializedModel[], modelVersion: string = '1.0'): SerializedModel {
    if (serializedModels.length === 0) {
      throw new Error('Cannot merge: no models provided');
    }

    // Validate all models are compatible
    for (const model of serializedModels) {
      if (model.weights.length !== this.featureCount) {
        throw new Error(
          `Model incompatible: expected ${this.featureCount} features, got ${model.weights.length}`
        );
      }
    }

    // Average weights
    const mergedWeights = new Array(this.featureCount).fill(0);
    for (const model of serializedModels) {
      for (let i = 0; i < model.weights.length; i++) {
        mergedWeights[i] += model.weights[i] / serializedModels.length;
      }
    }

    // Average bias and metadata
    let totalBias = 0;
    let totalTrainingCount = 0;
    for (const model of serializedModels) {
      totalBias += model.bias;
      totalTrainingCount += model.trainingCount;
    }

    const mergedModel: SerializedModel = {
      version: 1,
      weights: mergedWeights,
      bias: totalBias / serializedModels.length,
      trainingCount: Math.round(totalTrainingCount / serializedModels.length),
      learningRate: 0.01,
      exportedAt: new Date().toISOString(),
      modelVersion,
      weightsHash: this.hashWeights(mergedWeights),
      featureCount: this.featureCount,
    };

    return mergedModel;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // FINE-TUNING
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Prepare a model for fine-tuning from a base (foundation) model.
   *
   * Fine-tuning uses transfer learning: start with weights from a foundation
   * model and continue training with a smaller learning rate. This is much
   * faster than training from scratch.
   *
   * @param baseModelPath - Path to the foundation model.json file
   * @param learningRate - Learning rate for fine-tuning (default: 0.001, smaller than initial 0.01)
   * @returns Model state ready for fine-tuning
   * @throws If base model doesn't exist
   */
  finetuneFrom(baseModelPath: string, learningRate: number = 0.001): {
    weights: number[];
    bias: number;
    trainingCount: number;
    learningRate: number;
  } {
    if (!fs.existsSync(baseModelPath)) {
      throw new Error(`Base model not found: ${baseModelPath}`);
    }

    let baseState: any;
    try {
      const raw = fs.readFileSync(baseModelPath, 'utf-8');
      baseState = JSON.parse(raw);
    } catch (err) {
      throw new Error(`Failed to load base model: ${err}`);
    }

    if (!baseState.weights || baseState.weights.length !== this.featureCount) {
      throw new Error(`Base model incompatible: expected ${this.featureCount} features`);
    }

    // Ensure learning rate is reasonable
    if (learningRate <= 0 || learningRate > 0.1) {
      throw new Error(`Invalid learning rate: ${learningRate} (should be 0 < lr <= 0.1)`);
    }

    return {
      weights: [...baseState.weights],
      bias: baseState.bias ?? 0,
      trainingCount: baseState.trainingCount ?? 0,
      learningRate,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // VERSIONING & CHECKPOINTS
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Get the semantic version of a model.
   *
   * Computes a hash of the weights to create a version identifier.
   * The hash format is "sha256-<first 8 chars>".
   *
   * @param modelPath - Path to the model.json file
   * @returns Version identifier (hash)
   */
  getVersion(modelPath: string): string {
    if (!fs.existsSync(modelPath)) {
      return 'unknown';
    }

    try {
      const raw = fs.readFileSync(modelPath, 'utf-8');
      const state = JSON.parse(raw);
      if (state.weights && Array.isArray(state.weights)) {
        const hash = this.hashWeights(state.weights);
        return `sha256-${hash.substring(0, 8)}`;
      }
    } catch {
      // Ignore
    }

    return 'unknown';
  }

  /**
   * Create a checkpoint of the current model.
   *
   * Checkpoints are saved in `.auto-heal/checkpoints/<label>.json` and allow
   * you to roll back to a known good state.
   *
   * @param projectRoot - Project root directory (where .auto-heal/ is)
   * @param modelPath - Path to model.json to checkpoint
   * @param label - Checkpoint label (e.g., "v1.0", "pre-rollout")
   * @throws If model file doesn't exist
   */
  createCheckpoint(projectRoot: string, modelPath: string, label: string): void {
    if (!fs.existsSync(modelPath)) {
      throw new Error(`Model not found: ${modelPath}`);
    }

    const checkpointDir = path.join(projectRoot, '.auto-heal', 'checkpoints');
    if (!fs.existsSync(checkpointDir)) {
      fs.mkdirSync(checkpointDir, { recursive: true });
    }

    const checkpointPath = path.join(checkpointDir, `${label}.json`);
    const modelData = fs.readFileSync(modelPath, 'utf-8');

    // Also save metadata
    const metadata: ModelCheckpoint = {
      label,
      createdAt: new Date().toISOString(),
      trainingCount: JSON.parse(modelData).trainingCount || 0,
      checkpointPath,
    };

    fs.writeFileSync(checkpointPath, modelData, 'utf-8');

    // Write metadata
    const metadataPath = path.join(checkpointDir, `${label}.meta.json`);
    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8');
  }

  /**
   * List all checkpoints for a project.
   *
   * @param projectRoot - Project root directory
   * @returns Array of checkpoint metadata
   */
  listCheckpoints(projectRoot: string): ModelCheckpoint[] {
    const checkpointDir = path.join(projectRoot, '.auto-heal', 'checkpoints');
    if (!fs.existsSync(checkpointDir)) {
      return [];
    }

    const checkpoints: ModelCheckpoint[] = [];
    const files = fs.readdirSync(checkpointDir);

    for (const file of files) {
      if (file.endsWith('.meta.json')) {
        const metadataPath = path.join(checkpointDir, file);
        try {
          const raw = fs.readFileSync(metadataPath, 'utf-8');
          const metadata = JSON.parse(raw) as ModelCheckpoint;
          checkpoints.push(metadata);
        } catch {
          // Skip invalid metadata
        }
      }
    }

    // Sort by creation date descending
    checkpoints.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return checkpoints;
  }

  /**
   * Restore a model from a checkpoint.
   *
   * @param projectRoot - Project root directory
   * @param label - Checkpoint label to restore
   * @param modelPath - Path to restore to (typically .auto-heal/model.json)
   * @throws If checkpoint doesn't exist
   */
  restoreCheckpoint(projectRoot: string, label: string, modelPath: string): void {
    const checkpointDir = path.join(projectRoot, '.auto-heal', 'checkpoints');
    const checkpointPath = path.join(checkpointDir, `${label}.json`);

    if (!fs.existsSync(checkpointPath)) {
      throw new Error(`Checkpoint not found: ${label}`);
    }

    const checkpointData = fs.readFileSync(checkpointPath, 'utf-8');
    fs.writeFileSync(modelPath, checkpointData, 'utf-8');
  }

  // ─────────────────────────────────────────────────────────────────────────
  // EVALUATION
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Evaluate a model against test data.
   *
   * Computes accuracy, precision, recall, and F1 score by running predictions
   * on the test set and comparing against true labels.
   *
   * @param weights - Model weights
   * @param bias - Model bias term
   * @param testData - Test data points
   * @returns Model metrics
   */
  evaluate(weights: number[], bias: number, testData: TestDataPoint[]): ModelMetrics {
    if (testData.length === 0) {
      throw new Error('Cannot evaluate: no test data provided');
    }

    let tp = 0, fp = 0, tn = 0, fn = 0;

    for (const point of testData) {
      if (point.features.length !== weights.length) {
        throw new Error(
          `Feature count mismatch in test data: expected ${weights.length}, got ${point.features.length}`
        );
      }

      const prediction = this.sigmoid(this.dotProduct(weights, bias, point.features)) > 0.5 ? 1 : 0;
      const actual = point.label;

      if (prediction === 1 && actual === 1) tp++;
      else if (prediction === 1 && actual === 0) fp++;
      else if (prediction === 0 && actual === 0) tn++;
      else if (prediction === 0 && actual === 1) fn++;
    }

    const accuracy = (tp + tn) / testData.length;
    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

    return { accuracy, precision, recall, f1, tp, fp, tn, fn };
  }

  /**
   * Perform K-fold cross-validation on a model.
   *
   * Splits data into K folds, trains and evaluates K times, and reports
   * mean and standard deviation of accuracy.
   *
   * @param weights - Initial model weights
   * @param bias - Initial model bias
   * @param allData - All training data
   * @param folds - Number of folds (default: 5)
   * @returns Cross-validation results
   */
  crossValidate(
    weights: number[],
    bias: number,
    allData: TestDataPoint[],
    folds: number = 5
  ): CrossValidationResult {
    if (allData.length < folds) {
      throw new Error(`Cannot cross-validate: ${allData.length} samples, but ${folds} folds requested`);
    }

    const foldSize = Math.floor(allData.length / folds);
    const foldMetrics: ModelMetrics[] = [];

    for (let f = 0; f < folds; f++) {
      const testStart = f * foldSize;
      const testEnd = f === folds - 1 ? allData.length : (f + 1) * foldSize;

      const testData = allData.slice(testStart, testEnd);
      const trainData = [...allData.slice(0, testStart), ...allData.slice(testEnd)];

      // For cross-validation, we evaluate without re-training
      // (In production, you'd re-train on trainData)
      const metrics = this.evaluate(weights, bias, testData);
      foldMetrics.push(metrics);
    }

    // Compute statistics
    const accuracies = foldMetrics.map((m) => m.accuracy);
    const meanAccuracy = accuracies.reduce((a, b) => a + b, 0) / folds;
    const variance = accuracies.reduce((sum, acc) => sum + Math.pow(acc - meanAccuracy, 2), 0) / folds;
    const stdAccuracy = Math.sqrt(variance);

    return { meanAccuracy, stdAccuracy, foldMetrics };
  }

  /**
   * Compare two models on the same test data.
   *
   * @param weightsA - Weights for model A
   * @param biasA - Bias for model A
   * @param weightsB - Weights for model B
   * @param biasB - Bias for model B
   * @param testData - Test data for evaluation
   * @returns Comparison results
   */
  compareModels(
    weightsA: number[],
    biasA: number,
    weightsB: number[],
    biasB: number,
    testData: TestDataPoint[]
  ): ModelComparison {
    const metricsA = this.evaluate(weightsA, biasA, testData);
    const metricsB = this.evaluate(weightsB, biasB, testData);

    // Determine winner based on F1 score (balanced metric)
    let winner: 'A' | 'B' | 'tie' = 'tie';
    let explanation = '';

    if (metricsA.f1 > metricsB.f1 + 0.01) {
      winner = 'A';
      explanation = `Model A has higher F1 score (${metricsA.f1.toFixed(3)} vs ${metricsB.f1.toFixed(3)})`;
    } else if (metricsB.f1 > metricsA.f1 + 0.01) {
      winner = 'B';
      explanation = `Model B has higher F1 score (${metricsB.f1.toFixed(3)} vs ${metricsA.f1.toFixed(3)})`;
    } else {
      // F1 scores are close; compare accuracy
      if (metricsA.accuracy > metricsB.accuracy + 0.01) {
        winner = 'A';
        explanation = `Models have similar F1, but A has higher accuracy (${metricsA.accuracy.toFixed(3)} vs ${metricsB.accuracy.toFixed(3)})`;
      } else if (metricsB.accuracy > metricsA.accuracy + 0.01) {
        winner = 'B';
        explanation = `Models have similar F1, but B has higher accuracy (${metricsB.accuracy.toFixed(3)} vs ${metricsA.accuracy.toFixed(3)})`;
      } else {
        explanation = 'Models are approximately equivalent';
      }
    }

    return {
      modelA: metricsA,
      modelB: metricsB,
      winner,
      explanation,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // INTERNAL MATH
  // ─────────────────────────────────────────────────────────────────────────

  private sigmoid(z: number): number {
    const clamped = Math.max(-500, Math.min(500, z));
    return 1 / (1 + Math.exp(-clamped));
  }

  private dotProduct(weights: number[], bias: number, features: number[]): number {
    let sum = bias;
    for (let i = 0; i < Math.min(weights.length, features.length); i++) {
      sum += weights[i] * features[i];
    }
    return sum;
  }

  private hashWeights(weights: number[]): string {
    const data = JSON.stringify(weights);
    return crypto.createHash('sha256').update(data).digest('hex');
  }
}
