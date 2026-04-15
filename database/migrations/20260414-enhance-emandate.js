'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    console.log('Migration: Enhance emandate table for auth_type');
    
    try {
      // Add auth_type ENUM column
      const authType = await queryInterface.describeTable('emandate').then(attrs => attrs.auth_type).catch(() => null);
      
      if (!authType) {
        await queryInterface.addColumn('emandate', 'auth_type', {
          type: Sequelize.ENUM('netbanking', 'debitcard', 'upi'),
          allowNull: true
        });
        console.log('✓ Added auth_type column to emandate');
      }

      // Add max_amount column
      const maxAmount = await queryInterface.describeTable('emandate').then(attrs => attrs.max_amount).catch(() => null);
      if (!maxAmount) {
        await queryInterface.addColumn('emandate', 'max_amount', {
          type: Sequelize.DECIMAL(12, 2),
          allowNull: true
        });
        console.log('✓ Added max_amount column');
      }

      // Add expiry_date column
      const expiryDate = await queryInterface.describeTable('emandate').then(attrs => attrs.expiry_date).catch(() => null);
      if (!expiryDate) {
        await queryInterface.addColumn('emandate', 'expiry_date', {
          type: Sequelize.DATE,
          allowNull: true
        });
        console.log('✓ Added expiry_date column');
      }

      // Add mandate_data JSONB column
      const mandateData = await queryInterface.describeTable('emandate').then(attrs => attrs.mandate_data).catch(() => null);
      if (!mandateData) {
        await queryInterface.addColumn('emandate', 'mandate_data', {
          type: Sequelize.JSONB,
          allowNull: true
        });
        console.log('✓ Added mandate_data column');
      }

      // Rename emandate_status to status if it exists
      const status = await queryInterface.describeTable('emandate').then(attrs => attrs.status).catch(() => null);
      if (!status) {
        const emandateStatus = await queryInterface.describeTable('emandate').then(attrs => attrs.emandate_status).catch(() => null);
        if (emandateStatus) {
          try {
            await queryInterface.renameColumn('emandate', 'emandate_status', 'status');
            console.log('✓ Renamed emandate_status to status');
          } catch (err) {
            console.log('Note: status column rename skipped', err.message);
          }
        }
      }
    } catch (err) {
      console.log('Note: Emandate table columns may vary', err.message);
    }
  },

  async down(queryInterface) {
    try {
      await queryInterface.removeColumn('emandate', 'auth_type');
      await queryInterface.removeColumn('emandate', 'max_amount');
      await queryInterface.removeColumn('emandate', 'expiry_date');
      await queryInterface.removeColumn('emandate', 'mandate_data');
      console.log('✓ Reverted emandate table');
    } catch (err) {
      console.log('Note: Down migration skipped', err.message);
    }
  }
};
