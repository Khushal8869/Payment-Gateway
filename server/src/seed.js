import "dotenv/config";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { User, Product } from "./models.js";

await mongoose.connect(process.env.MONGO_URI || "mongodb://127.0.0.1:27017/freshkart");
const email = "admin@freshkart.local";
if (!await User.findOne({ email })) {
  await User.create({ name: "FreshKart Admin", email, password: await bcrypt.hash("ChangeMe123!", 12), role: "admin" });
}
if (!await Product.countDocuments()) {
  await Product.insertMany([
    { name: "Fresh Tomatoes", category: "Vegetables", price: 32, unit: "500 g", stock: 50, featured: true, image: "https://images.unsplash.com/photo-1546094096-0df4bcaaa337?w=700" },
    { name: "Farm Potatoes", category: "Vegetables", price: 28, unit: "1 kg", stock: 60, image: "https://images.unsplash.com/photo-1518977676601-b53f82aba655?w=700" },
    { name: "Sweet Bananas", category: "Fruits", price: 45, unit: "6 pieces", stock: 40, featured: true, image: "https://images.unsplash.com/photo-1571771894821-ce9b6c11b08e?w=700" },
    { name: "Fresh Milk", category: "Dairy", price:  ThirtyFive(), unit: "500 ml", stock: 45, image: "https://images.unsplash.com/photo-1563636619-e9143da7973b?w=700" },
    { name: "Premium Basmati Rice", category: "Grocery", price: 95, unit: "1 kg", stock: 30, image: "https://images.unsplash.com/photo-1586201375761-83865001e31c?w=700" },
    { name: "Masala Khichdi Meal", category: "Prepared Food", price: 119, unit: "1 meal", stock: 20, featured: true, image: "https://images.unsplash.com/photo-1596797038530-2c107229654b?w=700" },
    { name: "Dal Rice Combo", category: "Meal Combos", price: 149, unit: "1 combo", stock: 25, featured: true, image: "https://images.unsplash.com/photo-1512621776951-a57141f2eefd?w=700" },
    { name: "Crunchy Namkeen", category: "Snacks", price: 55, unit: "200 g", stock: 35, image: "https://images.unsplash.com/photo-1621939514649-280e2aa2f7e2?w=700" }
  ]);
}
function ThirtyFive() { return 35; }
console.log("Seed complete. Admin: admin@freshkart.local / ChangeMe123!");
await mongoose.disconnect();
