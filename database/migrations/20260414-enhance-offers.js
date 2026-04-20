'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    console.log('Migration: Enhance offers table');
    
    try {
      // Rename columns or add new ones to match model
      const loanAmount = await queryInterface.describeTable('offers').then(attrs => attrs.loan_amount).catch(() => null);
      
      if (!loanAmount) {
        const offerAmount = await queryInterface.describeTable('offers').then(attrs => attrs.offer_amount).catch(() => null);
        
        if (offerAmount) {
          // Rename offer_amount to loan_amount
          try {
            await queryInterface.renameColumn('offers', 'offer_amount', 'loan_amount');
            console.log('✓ Renamed offer_amount to loan_amount');
          } catch (err) {
            // If rename fails, add new column
            await queryInterface.addColumn('offers', 'loan_amount', {
              type: Sequelize.DECIMAL(12, 2),
              allowNull: true
            });
            console.log('✓ Added loan_amount column to offers');
          }
        }
      }

      // Add tenure column if needed  
      const tenure = await queryInterface.describeTable('offers').then(attrs => attrs.tenure).catch(() => null);
      if (!tenure) {
        const tenureMonths = await queryInterface.describeTable('offers').then(attrs => attrs.tenure_months).catch(() => null);
        
        if (tenureMonths) {
          try {
            await queryInterface.renameColumn('offers', 'tenure_months', 'tenure');
            console.log('✓ Renamed tenure_months to tenure');
          } catch (err) {
            console.log('Note: tenure column handling', err.message);
          }
        }
      }

      // Add interest_rate if needed
      const interestRate = await queryInterface.describeTable('offers').then(attrs => attrs.interest_rate).catch(() => null);
      if (!interestRate) {
        await queryInterface.addColumn('offers', 'interest_rate', {
          type: Sequelize.DECIMAL(5, 2),
          allowNull: true
        });
        console.log('✓ Added interest_rate column');
      }

      // Add offer_data for storing raw offer response
      const offerData = await queryInterface.describeTable('offers').then(attrs => attrs.offer_data).catch(() => null);
      if (!offerData) {
        await queryInterface.addColumn('offers', 'offer_data', {
          type: Sequelize.JSONB,
          allowNull: true
        });
        console.log('✓ Added offer_data column');
      }

      // Add processing_fee column
      const processingFee = await queryInterface.describeTable('offers').then(attrs => attrs.processing_fee).catch(() => null);
      if (!processingFee) {
        await queryInterface.addColumn('offers', 'processing_fee', {
          type: Sequelize.DECIMAL(12, 2),
          allowNull: true,
          defaultValue: 0
        });
        console.log('✓ Added processing_fee column');
      }
    } catch (err) {
      console.log('Note: Offers table columns may vary', err.message);
    }
  },

  async down(queryInterface) {
    try {
      // This is tricky for renames, so we'll be conservative
      console.log('Note: Down migration skipped for column renames');
    } catch (err) {
      console.log('Note: Down migration skipped', err.message);
    }
  }
};
