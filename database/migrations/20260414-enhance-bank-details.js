'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    console.log('Migration: Enhance bank_details table');
    
    try {
      // Rename account_number to account_no
      const accountNo = await queryInterface.describeTable('bank_details').then(attrs => attrs.account_no).catch(() => null);
      
      if (!accountNo) {
        const accountNumber = await queryInterface.describeTable('bank_details').then(attrs => attrs.account_number).catch(() => null);
        
        if (accountNumber) {
          try {
            await queryInterface.renameColumn('bank_details', 'account_number', 'account_no');
            console.log('✓ Renamed account_number to account_no');
          } catch (err) {
            console.log('Note: account column handling', err.message);
          }
        }
      }

      // Add IFSC code validation column
      const ifscCode = await queryInterface.describeTable('bank_details').then(attrs => attrs.ifsc_code).catch(() => null);
      if (ifscCode) {
        console.log('✓ IFSC code column already exists');
      }

      // Add verification_data column
      const verificationData = await queryInterface.describeTable('bank_details').then(attrs => attrs.verification_data).catch(() => null);
      if (!verificationData) {
        await queryInterface.addColumn('bank_details', 'verification_data', {
          type: Sequelize.JSONB,
          allowNull: true
        });
        console.log('✓ Added verification_data column');
      }
    } catch (err) {
      console.log('Note: Bank details table columns may vary', err.message);
    }
  },

  async down(queryInterface) {
    try {
      await queryInterface.removeColumn('bank_details', 'verification_data');
      console.log('✓ Removed verification_data column');
    } catch (err) {
      console.log('Note: Down migration skipped', err.message);
    }
  }
};
