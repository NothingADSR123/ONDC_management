const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
  const Submission = sequelize.define('Submission', {
    submission_id: {
      type: DataTypes.STRING(100),
      primaryKey: true,
      allowNull: false
    },
    transaction_id: {
      type: DataTypes.STRING(100),
      allowNull: false,
      index: true
    },
    form_type: {
      type: DataTypes.STRING(50),
      allowNull: false,
      comment: 'Types: lead_form, bank_form, consent_form'
    },
    form_data: {
      type: DataTypes.JSONB,
      allowNull: false,
      comment: 'JSON with form-specific fields'
    }
  }, {
    tableName: 'submissions',
    timestamps: false,
    underscored: false,
    indexes: [
      { fields: ['transaction_id'] },
      { fields: ['form_type'] }
    ]
  });

  Submission.associate = (models) => {
    Submission.belongsTo(models.Transaction, {
      foreignKey: 'transaction_id',
      targetKey: 'transaction_id',
      as: 'transaction'
    });
  };

  return Submission;
};
