require("dotenv").config();
const TelegramBot = require("node-telegram-bot-api");
const { MongoClient, ObjectId } = require("mongodb");
const cron = require("node-cron");

if (!process.env.BOT_TOKEN) process.exit(1);
if (!process.env.MONGO_URL) process.exit(1);

const bot = new TelegramBot(process.env.BOT_TOKEN, { polling: true });
const client = new MongoClient(process.env.MONGO_URL);

let db;

const ADMIN_GROUP = process.env.ADMIN_GROUP_ID;

const STREAM_GROUPS = [
  { chatId: process.env.STREAM_GROUP_ID_1, topicId: process.env.STREAM_TOPIC_ID_1 },
  { chatId: process.env.STREAM_GROUP_ID_2, topicId: process.env.STREAM_TOPIC_ID_2 }
];

const dayNames = [
  "Pazar",
  "Pazartesi",
  "Salı",
  "Çarşamba",
  "Perşembe",
  "Cuma",
  "Cumartesi"
];

const userState = {};

function isAdmin(chatId) {
  if (!ADMIN_GROUP) return true;
  return String(chatId) === String(ADMIN_GROUP);
}

function todayName() {
  return dayNames[new Date().getDay()];
}

function todayDate() {
  return new Date().toISOString().split("T")[0];
}

async function start() {
  await client.connect();
  db = client.db("cevabot");

  await db.collection("companies").createIndex({ name: 1 }, { unique: true });
  await db.collection("streamers").createIndex({ name: 1 }, { unique: true });
  await db.collection("weeklyPlans").createIndex(
    { name: 1, company: 1, day: 1 },
    { unique: true }
  );

  console.log("Mongo hazır");
}

start();

function mainMenu(chatId) {
  if (!isAdmin(chatId)) return;

  bot.sendMessage(chatId, "📋 Menü", {
    reply_markup: {
      inline_keyboard: [
        [{ text: "🏢 Firmalar", callback_data: "firms" }],
        [{ text: "👤 Yayıncılar", callback_data: "streamers" }],
        [{ text: "📅 Planlar", callback_data: "plans" }],
        [{ text: "📊 Bugün", callback_data: "today" }],
        [{ text: "📢 Hatırlatma Gönder", callback_data: "manual_reminder" }]
      ]
    }
  });
}


bot.onText(/\/start/, (msg) => {
  if (!isAdmin(msg.chat.id)) {
    return bot.sendMessage(msg.chat.id, "Bu bot sadece admin grubunda yönetilir.");
  }
  mainMenu(msg.chat.id);
});


bot.on("message", async (msg) => {
  const chatId = msg.chat.id;
  if (!userState[chatId]) return;
  const state = userState[chatId];

  if (state.step === "add_firm") {
    try {
      await db.collection("companies").insertOne({ name: msg.text });
      delete userState[chatId];
      bot.sendMessage(chatId, "Firma eklendi ✅");
    } catch {
      bot.sendMessage(chatId, "Firma zaten var.");
    }
  }

  if (state.step === "add_streamer") {
    try {
      await db.collection("streamers").insertOne({ name: msg.text });
      delete userState[chatId];
      bot.sendMessage(chatId, "Yayıncı eklendi ✅");
    } catch {
      bot.sendMessage(chatId, "Yayıncı zaten var.");
    }
  }
});


bot.on("callback_query", async (query) => {
  const chatId = query.message.chat.id;
  const data = query.data;

  try { await bot.answerCallbackQuery(query.id); } catch {}

  if (!isAdmin(chatId) && !data.startsWith("group_complete_")) return;

  try {

    if (data === "menu") return mainMenu(chatId);

    if (data === "manual_reminder") {
      await sendReminder();
      return bot.sendMessage(chatId, "Hatırlatma gönderildi ✅");
    }

    if (data === "firms") {
      return bot.sendMessage(chatId, "🏢 Firmalar", {
        reply_markup: {
          inline_keyboard: [
            [{ text: "➕ Firma Ekle", callback_data: "add_firm" }],
            [{ text: "🔙 Menü", callback_data: "menu" }]
          ]
        }
      });
    }

    if (data === "add_firm") {
      userState[chatId] = { step: "add_firm" };
      return bot.sendMessage(chatId, "Firma adı yaz:");
    }

    if (data === "streamers") {
      return bot.sendMessage(chatId, "👤 Yayıncılar", {
        reply_markup: {
          inline_keyboard: [
            [{ text: "➕ Yayıncı Ekle", callback_data: "add_streamer" }],
            [{ text: "🔙 Menü", callback_data: "menu" }]
          ]
        }
      });
    }

    if (data === "add_streamer") {
      userState[chatId] = { step: "add_streamer" };
      return bot.sendMessage(chatId, "Yayıncı adı yaz:");
    }

    if (data === "plans") {
      return bot.sendMessage(chatId, "📅 Plan İşlemleri", {
        reply_markup: {
          inline_keyboard: [
            [{ text: "➕ Toplu Plan Ekle", callback_data: "add_plan" }],
            [{ text: "📋 Planları Listele", callback_data: "list_plans" }],
            [{ text: "🗑 Plan Sil", callback_data: "delete_plan" }],
            [{ text: "🔙 Menü", callback_data: "menu" }]
          ]
        }
      });
    }

    if (data === "list_plans") {
      const plans = await db.collection("weeklyPlans").find().toArray();
      if (!plans.length) return bot.sendMessage(chatId, "Plan yok.");
      let text = "📅 Planlar\n\n";
      plans.forEach(p => { text += `${p.day} | ${p.company} - ${p.name}\n`; });
      return bot.sendMessage(chatId, text);
    }

    if (data === "delete_plan") {
      const plans = await db.collection("weeklyPlans").find().toArray();
      const buttons = plans.map(p => ([{
        text: `${p.day} | ${p.company} - ${p.name}`,
        callback_data: `delete_plan_${p._id}`
      }]));
      return bot.sendMessage(chatId, "Silinecek plan:", {
        reply_markup: { inline_keyboard: buttons }
      });
    }

    if (data.startsWith("delete_plan_")) {
      const id = data.replace("delete_plan_", "");
      await db.collection("weeklyPlans").deleteOne({ _id: new ObjectId(id) });
      return bot.sendMessage(chatId, "Plan silindi ✅");
    }

    if (data === "today") {
      const today = todayName();
      const plans = await db.collection("weeklyPlans")
        .find({ day: today, completedDate: { $ne: todayDate() } })
        .toArray();
      if (!plans.length) return bot.sendMessage(chatId, "Bugün yayın kalmadı.");
      let text = `📊 Bugün (${today})\n\n`;
      plans.forEach(p => { text += `${p.company} - ${p.name}\n`; });
      return bot.sendMessage(chatId, text);
    }

    if (data === "add_plan") {
      const streamers = await db.collection("streamers").find().toArray();
      const buttons = streamers.map(s => ([{ text: s.name, callback_data: `plan_streamer_${s.name}` }]));
      return bot.sendMessage(chatId, "Yayıncı seç:", { reply_markup: { inline_keyboard: buttons } });
    }

    if (data.startsWith("plan_streamer_")) {
      const name = data.replace("plan_streamer_", "");
      userState[chatId] = { name, selectedDays: [] };
      const firms = await db.collection("companies").find().toArray();
      const buttons = firms.map(f => ([{ text: f.name, callback_data: `plan_company_${f.name}` }]));
      return bot.sendMessage(chatId, "Firma seç:", { reply_markup: { inline_keyboard: buttons } });
    }

    if (data.startsWith("plan_company_")) {
      const company = data.replace("plan_company_", "");
      userState[chatId].company = company;
      return showMultiDayMenu(chatId);
    }

    if (data.startsWith("toggle_day_")) {
      const day = data.replace("toggle_day_", "");
      const state = userState[chatId];
      if (!state) return;
      if (state.selectedDays.includes(day)) state.selectedDays = state.selectedDays.filter(d => d !== day);
      else state.selectedDays.push(day);
      return showMultiDayMenu(chatId);
    }

    if (data === "save_multi_days") {
      const state = userState[chatId];
      if (!state || !state.selectedDays.length) return bot.sendMessage(chatId, "En az 1 gün seç.");
      for (const day of state.selectedDays) {
        try {
          await db.collection("weeklyPlans").insertOne({ name: state.name, company: state.company, day, completedDate: null });
        } catch {}
      }
      delete userState[chatId];
      return bot.sendMessage(chatId, "Toplu plan eklendi ✅");
    }

if (data.startsWith("group_complete_")) {

  const id = data.replace("group_complete_", "");

  await db.collection("weeklyPlans").updateOne(
    { _id: new ObjectId(id) },
    { $set: { completedDate: todayDate() } }
  );

  const threadId = query.message.message_thread_id;

  if (threadId) {
    return bot.sendMessage(
      chatId,
      "Yayın tamamlandı ✅",
      { message_thread_id: threadId }
    );
  }

  return bot.sendMessage(chatId, "Yayın tamamlandı ✅");

}

  } catch (err) {
    console.log(err);
  }
});

function showMultiDayMenu(chatId) {
  const state = userState[chatId];
  const buttons = dayNames.map(d => ([{ text: state.selectedDays.includes(d) ? `✅ ${d}` : d, callback_data: `toggle_day_${d}` }]));
  buttons.push([{ text: "💾 Kaydet", callback_data: "save_multi_days" }]);
  buttons.push([{ text: "🔙 Menü", callback_data: "menu" }]);
  bot.sendMessage(chatId, "Günleri seç:", { reply_markup: { inline_keyboard: buttons } });
}


async function sendReminder() {
  const today = todayName();
  const plans = await db.collection("weeklyPlans")
    .find({ day: today, completedDate: { $ne: todayDate() } })
    .toArray();
  if (!plans.length) return;

  let text = `📢 BUGÜN YAYINI KALANLAR (${today})\n\n`;
  const buttons = plans.map(p => ([{ text: `Tamamla: ${p.name} (${p.company})`, callback_data: `group_complete_${p._id}` }]));

  for (const g of STREAM_GROUPS) {
    if (!g.chatId) continue;
    try {
      if (g.topicId) {
        await bot.sendMessage(g.chatId, text, { message_thread_id: Number(g.topicId), reply_markup: { inline_keyboard: buttons } });
      } else {
        await bot.sendMessage(g.chatId, text, { reply_markup: { inline_keyboard: buttons } });
      }
    } catch (err) { console.log("Gönderim hatası:", err.message); }
  }
}

// Cron işleri
cron.schedule("0 12 * * *", sendReminder);
cron.schedule("0 18 * * *", sendReminder);
cron.schedule("0 21 * * *", sendReminder);
cron.schedule("0 22 * * *", sendReminder);
cron.schedule("0 03 * * *", sendReminder);

console.log("Bot aktif 🤖");