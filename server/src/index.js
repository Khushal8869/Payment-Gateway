import "dotenv/config";
import express from "express";
import mongoose from "mongoose";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import Razorpay from "razorpay";
import { User, Product, Order } from "./models.js";
import { protect, adminOnly } from "./middleware.js";

const app = express();
app.use(helmet());
app.use(cors({ origin: process.env.CLIENT_URL || "http://localhost:5173" }));
app.use(express.json({ limit: "1mb" }));
app.use("/api", rateLimit({ windowMs: 15 * 60 * 1000, limit: 300 }));
const sign = user => jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: "7d" });
const safeUser = user => ({ id: user._id, name: user.name, email: user.email, role: user.role });

app.get("/api/health", (_, res) => res.json({ status: "ok", service: "FreshKart API" }));

app.post("/api/auth/register", async (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password || password.length < 8) return res.status(400).json({ message: "Name, valid email and password (8+ characters) are required." });
    if (await User.findOne({ email })) return res.status(409).json({ message: "Email already registered." });
    const user = await User.create({ name, email, password: await bcrypt.hash(password, 12) });
    res.status(201).json({ token: sign(user), user: safeUser(user) });
  } catch (e) { res.status(400).json({ message: e.message }); }
});
app.post("/api/auth/login", async (req, res) => {
  const user = await User.findOne({ email: String(req.body.email || "").toLowerCase() });
  if (!user || !(await bcrypt.compare(req.body.password || "", user.password))) return res.status(401).json({ message: "Incorrect email or password." });
  res.json({ token: sign(user), user: safeUser(user) });
});
app.get("/api/auth/me", protect, (req, res) => res.json({ user: safeUser(req.user) }));

app.get("/api/products", async (req, res) => {
  const filter = { active: true, stock: { $gt: 0 } };
  if (req.query.category && req.query.category !== "All") filter.category = req.query.category;
  if (req.query.q) filter.name = { $regex: String(req.query.q), $options: "i" };
  const products = await Product.find(filter).sort({ featured: -1, createdAt: -1 }).limit(100);
  res.json(products);
});
app.get("/api/products/:id", async (req, res) => {
  const product = await Product.findOne({ _id: req.params.id, active: true });
  if (!product) return res.status(404).json({ message: "Product not found." });
  res.json(product);
});

async function priceCart(items) {
  if (!Array.isArray(items) || !items.length) throw new Error("Your cart is empty.");
  const ids = items.map(i => i.productId);
  const products = await Product.find({ _id: { $in: ids }, active: true });
  const map = new Map(products.map(p => [String(p._id), p]));
  let subtotal = 0;
  const lineItems = items.map(i => {
    const p = map.get(String(i.productId)), quantity = Number(i.quantity);
    if (!p || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) throw new Error("Invalid cart item.");
    if (p.stock < quantity) throw new Error(`${p.name} does not have enough stock.`);
    subtotal += p.price * quantity;
    return { product: p._id, name: p.name, quantity, unitPrice: p.price };
  });
  return { lineItems, subtotal, deliveryFee: subtotal >= 499 ? 0 : 35, total: subtotal + (subtotal >= 499 ? 0 : 35), products };
}
function addressValid(a) {
  return a?.name && a?.phone && a?.line1 && a?.city && a?.pincode;
}
async function createOrder(user, priced, address, method, extra = {}) {
  if (!addressValid(address)) throw new Error("Please complete all required delivery address fields.");
  for (const p of priced.products) {
    const line = priced.lineItems.find(x => String(x.product) === String(p._id));
    if (line) {
      const result = await Product.updateOne({ _id: p._id, stock: { $gte: line.quantity } }, { $inc: { stock: -line.quantity } });
      if (!result.modifiedCount) throw new Error(`${p.name} just went out of stock. Please refresh your cart.`);
    }
  }
  return Order.create({ user: user._id, items: priced.lineItems, address, subtotal: priced.subtotal, deliveryFee: priced.deliveryFee, total: priced.total, paymentMethod: method, ...extra });
}
app.post("/api/orders/cod", protect, async (req, res) => {
  try {
    const priced = await priceCart(req.body.items);
    const order = await createOrder(req.user, priced, req.body.address, "cod");
    res.status(201).json({ order });
  } catch (e) { res.status(400).json({ message: e.message }); }
});
app.get("/api/orders/my", protect, async (req, res) => {
  res.json(await Order.find({ user: req.user._id }).sort({ createdAt: -1 }));
});

function razorpayClient() {
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) throw new Error("Razorpay is not configured. Add test keys to server/.env.");
  return new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
}
app.post("/api/payments/create-order", protect, async (req, res) => {
  try {
    const priced = await priceCart(req.body.items);
    const rpOrder = await razorpayClient().orders.create({ amount: Math.round(priced.total * 100), currency: "INR", receipt: `fk_${Date.now()}` });
    res.json({ razorpayOrderId: rpOrder.id, amount: rpOrder.amount, currency: rpOrder.currency, keyId: process.env.RAZORPAY_KEY_ID });
  } catch (e) { res.status(400).json({ message: e.message }); }
});
app.post("/api/payments/verify", protect, async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, items, address } = req.body;
    const expected = crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET).update(`${razorpay_order_id}|${razorpay_payment_id}`).digest("hex");
    const a = Buffer.from(expected), b = Buffer.from(razorpay_signature || "");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(400).json({ message: "Payment signature verification failed." });
    const priced = await priceCart(items);
    const order = await createOrder(req.user, priced, address, "razorpay", { paymentStatus: "paid", paymentId: razorpay_payment_id, razorpayOrderId: razorpay_order_id });
    res.status(201).json({ order });
  } catch (e) { res.status(400).json({ message: e.message }); }
});

app.get("/api/admin/summary", protect, adminOnly, async (_, res) => {
  const [orders, products, customers, revenue] = await Promise.all([
    Order.countDocuments(), Product.countDocuments({ active: true }), User.countDocuments({ role: "customer" }),
    Order.aggregate([{ $match: { paymentStatus: "paid" } }, { $group: { _id: null, total: { $sum: "$total" } } }])
  ]);
  res.json({ orders, products, customers, revenue: revenue[0]?.total || 0 });
});
app.get("/api/admin/orders", protect, adminOnly, async (_, res) => res.json(await Order.find().populate("user", "name email").sort({ createdAt: -1 })));
app.patch("/api/admin/orders/:id/status", protect, adminOnly, async (req, res) => {
  const allowed = ["Placed", "Confirmed", "Preparing", "Out for delivery", "Delivered", "Cancelled"];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ message: "Invalid order status." });
  const order = await Order.findByIdAndUpdate(req.params.id, { status: req.body.status }, { new: true });
  if (!order) return res.status(404).json({ message: "Order not found." });
  res.json(order);
});
app.post("/api/admin/products", protect, adminOnly, async (req, res) => {
  try { res.status(201).json(await Product.create(req.body)); } catch (e) { res.status(400).json({ message: e.message }); }
});
app.patch("/api/admin/products/:id", protect, adminOnly, async (req, res) => {
  const product = await Product.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true });
  if (!product) return res.status(404).json({ message: "Product not found." });
  res.json(product);
});
app.delete("/api/admin/products/:id", protect, adminOnly, async (req, res) => {
  await Product.findByIdAndUpdate(req.params.id, { active: false });
  res.json({ message: "Product archived." });
});

const start = async () => {
  if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET is required.");
  await mongoose.connect(process.env.MONGO_URI || "mongodb://127.0.0.1:27017/freshkart");
  app.listen(process.env.PORT || 5000, () => console.log(`FreshKart API running on ${process.env.PORT || 5000}`));
};
start().catch(err => { console.error(err); process.exit(1); });
