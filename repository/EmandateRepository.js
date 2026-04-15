const { Emandate } = require('../models');

class EmandateRepository {
  /**
   * Create emandate
   */
  static async create(appCode, data) {
    return await Emandate.create({
      application_code: appCode,
      order_id: data.order_id,
      customer_id: data.customer_id,
      token_id: data.token_id,
      mrn: data.mrn,
      auth_type: data.auth_type,
      max_amount: data.max_amount,
      expiry_date: data.expiry_date,
      status: data.status || data.emandate_status || 'PENDING',
      mandate_data: data.mandate_data
    });
  }

  /**
   * Find by application code
   */
  static async findByApplicationCode(appCode) {
    return await Emandate.findOne({
      where: { application_code: appCode },
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Get all mandates for application
   */
  static async findAllByApplicationCode(appCode) {
    return await Emandate.findAll({
      where: { application_code: appCode },
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Find by order ID
   */
  static async findByOrderId(orderId) {
    return await Emandate.findOne({
      where: { order_id: orderId }
    });
  }

  /**
   * Find authorized mandates
   */
  static async findAuthorized() {
    return await Emandate.findAll({
      where: { status: 'AUTHORIZED' },
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Find pending mandates
   */
  static async findPending() {
    return await Emandate.findAll({
      where: { status: 'PENDING' },
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Update emandate
   */
  static async update(appCode, data) {
    const [, mandates] = await Emandate.update(data, {
      where: { application_code: appCode },
      returning: true
    });
    return mandates[0];
  }

  /**
   * Update by order ID
   */
  static async updateByOrderId(orderId, data) {
    const [, mandates] = await Emandate.update(data, {
      where: { order_id: orderId },
      returning: true
    });
    return mandates[0];
  }

  /**
   * Update from Razorpay callback
   */
  static async updateFromCallback(appCode, data) {
    return await Emandate.update(
      {
        mrn: data.mrn,
        status: data.status || data.emandate_status || 'AUTHORIZED',
        mandate_data: data.mandate_data || {}
      },
      { where: { application_code: appCode }, returning: true }
    );
  }

  /**
   * Mark as authorized
   */
  static async markAuthorized(appCode, mrn, mandateData = {}) {
    return await Emandate.update(
      { status: 'AUTHORIZED', mrn, mandate_data: mandateData },
      { where: { application_code: appCode }, returning: true }
    );
  }

  /**
   * Mark as failed
   */
  static async markFailed(appCode) {
    return await Emandate.update(
      { status: 'FAILED' },
      { where: { application_code: appCode }, returning: true }
    );
  }

  /**
   * Find all emandate records
   */
  static async findAll(filters = {}) {
    return await Emandate.findAll({
      where: filters,
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Count emandate records
   */
  static async count(filters = {}) {
    return await Emandate.count({ where: filters });
  }

  /**
   * Delete emandate
   */
  static async delete(appCode) {
    return await Emandate.destroy({
      where: { application_code: appCode }
    });
  }
}

module.exports = EmandateRepository;
