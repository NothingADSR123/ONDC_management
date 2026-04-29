const { Application } = require('../models');

class ApplicationRepository {
  /**
   * Create new application
   */
  static async create(appCode, data) {
    const payload = {
      application_code: appCode,
      transaction_id: data.transaction_id,
      pan: data.pan,
      mobile: data.mobile,
      email: data.email,
      first_name: data.first_name,
      last_name: data.last_name,
      current_stage: data.current_stage || 'INITIATED',
      application_data: data.application_data || {}
    };

    // Only add optional fields if they're provided
    if (data.middle_name !== undefined) payload.middle_name = data.middle_name;
    if (data.dob !== undefined) payload.dob = data.dob;
    if (data.monthly_income !== undefined) payload.monthly_income = data.monthly_income;
    if (data.employment_type !== undefined) payload.employment_type = data.employment_type;
    if (data.company_name !== undefined) payload.company_name = data.company_name;
    if (data.pincode !== undefined) payload.pincode = data.pincode;

    return await Application.create(payload);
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
