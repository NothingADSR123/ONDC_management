const { BankDetail } = require('../models');

class BankDetailsRepository {
  /**
   * Create bank details
   */
  static async create(appCode, data) {
    return await BankDetail.create({
      application_code: appCode,
      account_no: data.account_no || data.account_number,
      ifsc_code: data.ifsc_code,
      account_type: data.account_type || 'Savings',
      bank_name: data.bank_name,
      verified: data.verified || false,
      verification_data: data.verification_data
    });
  }

  /**
   * Find by application code
   */
  static async findByApplicationCode(appCode) {
    return await BankDetail.findOne({
      where: { application_code: appCode },
      include: ['application']
    });
  }

  /**
   * Find verified bank details
   */
  static async findVerified() {
    return await BankDetail.findAll({
      where: { verified: true },
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Find unverified bank details
   */
  static async findUnverified() {
    return await BankDetail.findAll({
      where: { verified: false },
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Update bank details
   */
  static async update(appCode, data) {
    const [, details] = await BankDetail.update(data, {
      where: { application_code: appCode },
      returning: true
    });
    return details[0];
  }

  /**
   * Mark as verified
   */
  static async markVerified(appCode, verificationData = {}) {
    return await BankDetail.update(
      { verified: true, verification_data: verificationData },
      { where: { application_code: appCode }, returning: true }
    );
  }

  /**
   * Mark as unverified
   */
  static async markUnverified(appCode) {
    return await BankDetail.update(
      { verified: false },
      { where: { application_code: appCode }, returning: true }
    );
  }

  /**
   * Find all bank details
   */
  static async findAll(filters = {}) {
    return await BankDetail.findAll({
      where: filters,
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Count bank details
   */
  static async count(filters = {}) {
    return await BankDetail.count({ where: filters });
  }

  /**
   * Delete bank details
   */
  static async delete(appCode) {
    return await BankDetail.destroy({
      where: { application_code: appCode }
    });
  }
}

module.exports = BankDetailsRepository;
