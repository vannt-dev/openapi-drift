function handler(req, res) {
  res.json({ id: req.query.orderId });
}

module.exports = handler;
