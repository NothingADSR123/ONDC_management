'use strict';

// ⚠️ DEPRECATED: This migration is now handled by 20260414-enhance-offers.js
// Keeping this file for backward compatibility (safe no-op)
// Duplicate migration consolidation as per code review

module.exports = {
  async up(queryInterface, Sequelize) {
    console.log('Migration (NO-OP): Add processing_fee column to offers table - handled in 20260414-enhance-offers.js');
    
    try {
      // Check if processing_fee column exists
      const table = await queryInterface.describeTable('offers');
      
      if (!table.processing_fee) {
        console.log('⚠️ Column not found in 20260414-enhance-offers.js - adding here as fallback');
        await queryInterface.addColumn('offers', 'processing_fee', {
          type: Sequelize.DECIMAL(12, 2),
          allowNull: true,
          defaultValue: 0
        });
        console.log('✓ Added processing_fee column to offers table');
      } else {
        console.log('✓ processing_fee column already exists (was added in 20260414-enhance-offers.js)');
      }
    } catch (error) {
      console.error('❌ Migration failed:', error.message);
      throw error;
    }
  },

  async down(queryInterface, Sequelize) {
    console.log('Migration: Rollback - Remove processing_fee column from offers table');
    
    try {
      const table = await queryInterface.describeTable('offers');
      
      if (table.processing_fee) {
        await queryInterface.removeColumn('offers', 'processing_fee');
        console.log('✓ Removed processing_fee column from offers table');
      }
    } catch (error) {
      console.error('❌ Rollback failed:', error.message);
      throw error;
    }
  }
};
