const { Offer } = require('../models');

class OfferRepository {
  /**
   * Create offer
   */
  static async create(offerId, data) {
    return await Offer.create({
      offer_id: offerId,
      application_code: data.application_code,
      loan_amount: data.offer_amount || data.loan_amount,
      tenure: data.tenure_months || data.tenure,
      interest_rate: data.interest_rate,
      offer_data: { processing_fee: data.processing_fee || 0 }
    });
  }

  /**
   * Find by offer ID
   */
  static async findByOfferId(offerId) {
    return await Offer.findOne({
      where: { offer_id: offerId },
      include: ['application']
    });
  }

  /**
   * Find by offer ID (backward compatibility)
   */
  static async findById(offerId) {
    return await Offer.findOne({
      where: { offer_id: offerId }
    });
  }

  /**
   * Find by application code (returns first/latest offer)
   */
  static async findByApplicationCode(appCode) {
    return await Offer.findOne({
      where: { application_code: appCode }
    });
  }

  /**
   * Find latest offer for application
   */
  static async findLatestByApplicationCode(appCode) {
    return await Offer.findOne({
      where: { application_code: appCode },
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Find all by application (backward compatibility)
   */
  static async findAllByApplicationCode(appCode) {
    return await Offer.findAll({
      where: { application_code: appCode },
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Accept offer
   */
  static async accept(offerId) {
    return await Offer.update(
      { accepted: true, accepted_at: new Date() },
      { where: { offer_id: offerId }, returning: true }
    );
  }

  /**
   * Find accepted offers
   */
  static async findAccepted(filters = {}) {
    return await Offer.findAll({
      where: { ...filters, accepted: true },
      order: [['accepted_at', 'DESC']]
    });
  }

  /**
   * Update offer
   */
  static async update(offerId, data) {
    const [, offers] = await Offer.update(data, {
      where: { offer_id: offerId },
      returning: true
    });
    return offers[0];
  }

  /**
   * Find all offers
   */
  static async findAll(filters = {}) {
    return await Offer.findAll({
      where: filters,
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Count offers
   */
  static async count(filters = {}) {
    return await Offer.count({ where: filters });
  }

  /**
   * Delete offer
   */
  static async delete(offerId) {
    return await Offer.destroy({
      where: { offer_id: offerId }
    });
  }
}

module.exports = OfferRepository;
