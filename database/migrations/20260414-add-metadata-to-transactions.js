'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    console.log('Migration: Add JSONB metadata to transactions table');
    
    try {
      // Check if metadata column exists
      const metadata = await queryInterface.describeTable('transactions').then(attrs => attrs.metadata).catch(() => null);
      
      if (!metadata) {
        await queryInterface.addColumn('transactions', 'metadata', {
          type: Sequelize.JSONB,
          defaultValue: {},
          allowNull: true
        });
        console.log('✓ Added metadata column to transactions');
      }
    } catch (err) {
      console.log('Note: metadata column may already exist or table structure differs', err.message);
    }
  },

  async down(queryInterface) {
    try {
      await queryInterface.removeColumn('transactions', 'metadata');
      console.log('✓ Removed metadata column from transactions');
    } catch (err) {
      console.log('Note: Column removal skipped', err.message);
    }
  }
};
