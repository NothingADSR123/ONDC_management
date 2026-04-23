const { Transaction } = require('../models');

class TransactionRepository {
  /**
   * Create new transaction
   */
  static async create(transactionId, data) {
    return await Transaction.create({
      transaction_id: transactionId,
      submission_id: data.submission_id,
      application_code: data.application_code,
      current_stage: data.current_stage || 'INITIATED',
      status: data.status || 'PENDING',
      metadata: data.metadata || {}
    });
  }

  /**
   * Find by transaction_id
   */
  static async findByTxnId(transactionId) {
    return await Transaction.findOne({
      where: { transaction_id: transactionId },
      include: ['submissions', 'application']
    });
  }

  /**
   * Get transaction by ID (backward compatibility)
   */
  static async findById(transactionId) {
    return await Transaction.findOne({
      where: { transaction_id: transactionId }
    });
  }

  /**
   * Update stage
   */
  static async updateStage(transactionId, stage) {
    return await Transaction.update(
      { current_stage: stage },
      { where: { transaction_id: transactionId }, returning: true }
    );
  }

  /**
   * Update status
   */
  static async updateStatus(transactionId, status) {
    return await Transaction.update(
      { status },
      { where: { transaction_id: transactionId }, returning: true }
    );
  }

  /**
   * Update application code
   */
  static async updateApplicationCode(transactionId, appCode) {
    return await Transaction.update(
      { application_code: appCode },
      { where: { transaction_id: transactionId }, returning: true }
    );
  }

  /**
   * Update submission ID
   */
  static async updateSubmissionId(transactionId, submissionId) {
    return await Transaction.update(
      { submission_id: submissionId },
      { where: { transaction_id: transactionId }, returning: true }
    );
  }

  /**
   * Find all by status
   */
  static async findByStatus(status) {
    return await Transaction.findAll({
      where: { status },
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Find all by stage
   */
  static async findByStage(stage) {
    return await Transaction.findAll({
      where: { current_stage: stage },
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Find all transactions
   */
  static async findAll() {
    return await Transaction.findAll({
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Delete transaction
   */
  static async delete(transactionId) {
    return await Transaction.destroy({
      where: { transaction_id: transactionId }
    });
  }

  /**
   * Update metadata for storing ONDC callback data
   */
  static async updateMetadata(transactionId, metadataUpdate) {
    const transaction = await Transaction.findByPk(transactionId);
    if (!transaction) {
      throw new Error(`Transaction ${transactionId} not found`);
    }

    const currentMetadata = transaction.metadata || {};
    const updatedMetadata = { ...currentMetadata, ...metadataUpdate };

    return await Transaction.update(
      { metadata: updatedMetadata },
      { where: { transaction_id: transactionId }, returning: true }
    );
  }
}

module.exports = TransactionRepository;
