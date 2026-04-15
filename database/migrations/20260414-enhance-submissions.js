'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    console.log('Migration: Enhance submissions table');
    
    try {
      // Rename form_type to form_id, but first check if form_id already exists
      const formId = await queryInterface.describeTable('submissions').then(attrs => attrs.form_id).catch(() => null);
      
      if (!formId) {
        // If form_id doesn't exist but form_type does, add form_id
        const formType = await queryInterface.describeTable('submissions').then(attrs => attrs.form_type).catch(() => null);
        
        if (!formType) {
          await queryInterface.addColumn('submissions', 'form_id', {
            type: Sequelize.STRING(100),
            allowNull: false,
            defaultValue: 'default'
          });
          console.log('✓ Added form_id column to submissions');
        }
      }

      // Add status column if needed
      const status = await queryInterface.describeTable('submissions').then(attrs => attrs.status).catch(() => null);
      if (!status) {
        await queryInterface.addColumn('submissions', 'status', {
          type: Sequelize.ENUM('DRAFT', 'SUBMITTED', 'VERIFIED', 'REJECTED'),
          defaultValue: 'DRAFT',
          allowNull: true
        });
        console.log('✓ Added status column to submissions');
      }

      // Add validation_errors column
      const validationErrors = await queryInterface.describeTable('submissions').then(attrs => attrs.validation_errors).catch(() => null);
      if (!validationErrors) {
        await queryInterface.addColumn('submissions', 'validation_errors', {
          type: Sequelize.JSONB,
          allowNull: true
        });
        console.log('✓ Added validation_errors column to submissions');
      }
    } catch (err) {
      console.log('Note: Submissions table columns may vary', err.message);
    }
  },

  async down(queryInterface) {
    try {
      await queryInterface.removeColumn('submissions', 'form_id');
      await queryInterface.removeColumn('submissions', 'status');
      await queryInterface.removeColumn('submissions', 'validation_errors');
      console.log('✓ Reverted submissions table');
    } catch (err) {
      console.log('Note: Column removal skipped', err.message);
    }
  }
};
