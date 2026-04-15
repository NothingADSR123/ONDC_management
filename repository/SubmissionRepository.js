const { Submission } = require('../models');

class SubmissionRepository {
  /**
   * Create submission
   */
  static async create(submissionId, data) {
    return await Submission.create({
      submission_id: submissionId,
      transaction_id: data.transaction_id,
      form_type: data.form_type || data.formId || 'lead_form',  // Required field
      form_data: data.form_data,
      validation_errors: data.validation_errors
    });
  }

  /**
   * Find by submission ID
   */
  static async findBySubmissionId(submissionId) {
    return await Submission.findOne({
      where: { submission_id: submissionId },
      include: ['transaction']
    });
  }

  /**
   * Find by submission ID (backward compatibility)
   */
  static async findById(submissionId) {
    return await Submission.findOne({
      where: { submission_id: submissionId }
    });
  }

  /**
   * Find by transaction ID
   */
  static async findByTransactionId(transactionId) {
    return await Submission.findAll({
      where: { transaction_id: transactionId }
    });
  }

  /**
   * Find by form type (backward compatibility)
   */
  static async findLatestByFormType(transactionId, formType) {
    return await Submission.findOne({
      where: { transaction_id: transactionId, form_type: formType }
    });
  }

  /**
   * Find by form type
   */
  static async findByFormId(formId) {
    return await Submission.findAll({
      where: { form_type: formId }
    });
  }

  /**
   * Find by form type (removed - status column not in model)
   */
  // static async findByStatus(status) {
  //   return await Submission.findAll({
  //     where: { status },
  //     order: [['createdAt', 'DESC']]
  //   });
  // }

  /**
   * Update submission
   */
  static async update(submissionId, data) {
    const [, submissions] = await Submission.update(data, {
      where: { submission_id: submissionId },
      returning: true
    });
    return submissions[0];
  }

  /**
   * Update form data
   */
  static async updateFormData(submissionId, formData) {
    return await Submission.update(
      { form_data: formData },
      { where: { submission_id: submissionId }, returning: true }
    );
  }

  /**
   * Update status (removed - status column not in model)
   */
  // static async updateStatus(submissionId, status) {
  //   return await Submission.update(
  //     { status },
  //     { where: { submission_id: submissionId }, returning: true }
  //   );
  // }

  /**
   * Find all submissions
   */
  static async findAll(filters = {}) {
    return await Submission.findAll({
      where: filters
    });
  }

  /**
   * Count submissions
   */
  static async count(filters = {}) {
    return await Submission.count({ where: filters });
  }

  /**
   * Delete submission
   */
  static async delete(submissionId) {
    return await Submission.destroy({
      where: { submission_id: submissionId }
    });
  }

  /**
   * Batch delete by transaction
   */
  static async deleteByTransactionId(transactionId) {
    return await Submission.destroy({
      where: { transaction_id: transactionId }
    });
  }
}

module.exports = SubmissionRepository;
