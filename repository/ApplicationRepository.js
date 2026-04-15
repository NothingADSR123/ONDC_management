const { Application } = require('../models');

class ApplicationRepository {
  /**
   * Create new application
   */
  static async create(appCode, data) {
    return await Application.create({
      application_code: appCode,
      transaction_id: data.transaction_id,
      pan: data.pan,
      mobile: data.mobile,
      email: data.email,
      first_name: data.first_name,
      middle_name: data.middle_name,
      last_name: data.last_name,
      dob: data.dob,
      monthly_income: data.monthly_income,
      employment_type: data.employment_type,
      company_name: data.company_name,
      pincode: data.pincode,
      current_stage: data.current_stage || 'INITIATED',
      application_data: data.application_data || {}
    });
  }

  /**
   * Find by application code with relations
   */
  static async findByCode(appCode) {
    return await Application.findOne({
      where: { application_code: appCode },
      include: ['bankDetails', 'offers', 'transaction']
    });
  }

  /**
   * Find by application code (simple)
   */
  static async getByApplicationCode(appCode) {
    return await Application.findOne({
      where: { application_code: appCode }
    });
  }

  /**
   * Find by PAN
   */
  static async findByPAN(pan) {
    return await Application.findOne({
      where: { pan }
    });
  }

  /**
   * Find by PAN (backward compatibility)
   */
  static async findByPan(pan) {
    return await Application.findOne({
      where: { pan }
    });
  }

  /**
   * Find by mobile
   */
  static async findByMobile(mobile) {
    return await Application.findOne({
      where: { mobile }
    });
  }

  /**
   * Find by transaction ID
   */
  static async findByTransactionId(transactionId) {
    return await Application.findAll({
      where: { transaction_id: transactionId }
    });
  }

  /**
   * Update application
   */
  static async update(appCode, data) {
    const [, applications] = await Application.update(data, {
      where: { application_code: appCode },
      returning: true
    });
    return applications[0];
  }

  /**
   * Update status (backward compatibility)
   */
  static async updateStatus(appCode, status) {
    return await Application.update(
      { current_stage: status },
      { where: { application_code: appCode }, returning: true }
    );
  }

  /**
   * Find all applications
   */
  static async findAll(filters = {}) {
    return await Application.findAll({
      where: filters,
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Find by stage
   */
  static async findByStage(stage) {
    return await Application.findAll({
      where: { current_stage: stage },
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Count applications
   */
  static async count(filters = {}) {
    return await Application.count({ where: filters });
  }

  /**
   * Delete application
   */
  static async delete(appCode) {
    return await Application.destroy({
      where: { application_code: appCode }
    });
  }
}

module.exports = ApplicationRepository;
