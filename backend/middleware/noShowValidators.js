const { body, param } = require('express-validator');

const id = param('id').isMongoId().withMessage('Invalid id');
const note = body('note').optional().isString().isLength({ max: 1000 }).withMessage('The note is too long');

module.exports = {
  noShowNote: [id, note],
  noShowAnswer: [id, note, body('agree').isBoolean({ strict: true }).withMessage('agree must be true or false')],
};
