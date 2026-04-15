'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    console.log('Migration: Add application_data to applications table');
    
    try {
      const appData = await queryInterface.describeTable('applications').then(attrs => attrs.application_data).catch(() => null);
      
      if (!appData) {
        await queryInterface.addColumn('applications', 'application_data', {
          type: Sequelize.JSONB,
          allowNull: true
        });
        console.log('✓ Added application_data column to applications');
      }

      // Add missing columns
      const middle_name = await queryInterface.describeTable('applications').then(attrs => attrs.middle_name).catch(() => null);
      if (!middle_name) {
        await queryInterface.addColumn('applications', 'middle_name', {
          type: Sequelize.STRING(100),
          allowNull: true
        });
        console.log('✓ Added middle_name column');
      }

      const dob = await queryInterface.describeTable('applications').then(attrs => attrs.dob).catch(() => null);
      if (!dob) {
        await queryInterface.addColumn('applications', 'dob', {
          type: Sequelize.DATE,
          allowNull: true
        });
        console.log('✓ Added dob column');
      }

      const monthly_income = await queryInterface.describeTable('applications').then(attrs => attrs.monthly_income).catch(() => null);
      if (!monthly_income) {
        await queryInterface.addColumn('applications', 'monthly_income', {
          type: Sequelize.INTEGER,
          allowNull: true
        });
        console.log('✓ Added monthly_income column');
      }

      const employment_type = await queryInterface.describeTable('applications').then(attrs => attrs.employment_type).catch(() => null);
      if (!employment_type) {
        await queryInterface.addColumn('applications', 'employment_type', {
          type: Sequelize.STRING(50),
          allowNull: true
        });
        console.log('✓ Added employment_type column');
      }

      const company_name = await queryInterface.describeTable('applications').then(attrs => attrs.company_name).catch(() => null);
      if (!company_name) {
        await queryInterface.addColumn('applications', 'company_name', {
          type: Sequelize.STRING(200),
          allowNull: true
        });
        console.log('✓ Added company_name column');
      }

      const pincode = await queryInterface.describeTable('applications').then(attrs => attrs.pincode).catch(() => null);
      if (!pincode) {
        await queryInterface.addColumn('applications', 'pincode', {
          type: Sequelize.STRING(6),
          allowNull: true
        });
        console.log('✓ Added pincode column');
      }

      const current_stage = await queryInterface.describeTable('applications').then(attrs => attrs.current_stage).catch(() => null);
      if (!current_stage) {
        await queryInterface.addColumn('applications', 'current_stage', {
          type: Sequelize.STRING(50),
          allowNull: true
        });
        console.log('✓ Added current_stage column');
      }
    } catch (err) {
      console.log('Note: Some columns may already exist', err.message);
    }
  },

  async down(queryInterface) {
    try {
      await queryInterface.removeColumn('applications', 'application_data');
      await queryInterface.removeColumn('applications', 'middle_name');
      await queryInterface.removeColumn('applications', 'dob');
      await queryInterface.removeColumn('applications', 'monthly_income');
      await queryInterface.removeColumn('applications', 'employment_type');
      await queryInterface.removeColumn('applications', 'company_name');
      await queryInterface.removeColumn('applications', 'pincode');
      await queryInterface.removeColumn('applications', 'current_stage');
      console.log('✓ Removed added columns from applications');
    } catch (err) {
      console.log('Note: Column removal skipped', err.message);
    }
  }
};
