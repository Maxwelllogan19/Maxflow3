import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import twilio from "twilio";
import cron from "node-cron";
import { format } from "date-fns";
import { initializeApp, cert, getApp, getApps } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";

// Initialize Firebase Admin
// In AI Studio, we can use the default credential or just the project ID if running in GCP
const firebaseApp = getApps().length === 0 ? initializeApp({
  projectId: process.env.GOOGLE_CLOUD_PROJECT || "ai-studio-applet-webapp-94d2f"
}) : getApp();

const db = getFirestore(firebaseApp);

const app = express();
app.use(express.json());

const PORT = 3000;

// Twilio Setup
const getTwilioClient = () => {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) return null;
  return twilio(sid, token);
};

// API Route: Test Call
app.post("/api/test-call", async (req, res) => {
  const { phoneNumber, message } = req.body;
  const client = getTwilioClient();
  const twilioNumber = process.env.TWILIO_PHONE_NUMBER;

  if (!client || !twilioNumber) {
    return res.status(400).json({ error: "Twilio credentials not configured" });
  }

  try {
    const call = await client.calls.create({
      twiml: `<Response><Say voice="alice">${message || "Lembrete do MaxFlow!"}</Say></Response>`,
      to: phoneNumber,
      from: twilioNumber,
    });
    res.json({ success: true, callSid: call.sid });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// Cron Job: Check for due reminders every minute
cron.schedule("* * * * *", async () => {
  const now = new Date();
  const currentTime = format(now, 'HH:mm');
  const todayDate = format(now, 'yyyy-MM-dd');
  
  console.log(`Checking reminders for ${todayDate} at ${currentTime}...`);
  const client = getTwilioClient();
  const twilioNumber = process.env.TWILIO_PHONE_NUMBER;

  if (!client || !twilioNumber) return;

  try {
    // 1. Process Bills (Vencimentos)
    const billsSnap = await db.collection("bills")
      .where("dueDate", "==", todayDate)
      .where("reminderTime", "==", currentTime)
      .where("status", "==", "pendente")
      .where("notifiedServer", "!=", true)
      .get();

    for (const doc of billsSnap.docs) {
      const bill = doc.data();
      const userDoc = await db.collection("users").doc(bill.userId).get();
      const userData = userDoc.data();
      
      if (userData?.phoneNumber) {
        const message = `Lembrete de Pagamento: A conta "${bill.title}" vence hoje! Valor: R$ ${bill.amount}.`;
        
        // Send Call
        await client.calls.create({
          twiml: `<Response><Say voice="alice">${message}</Say></Response>`,
          to: userData.phoneNumber,
          from: twilioNumber,
        });

        // Send WhatsApp (requires sandboxed or approved number)
        await client.messages.create({
          from: `whatsapp:${twilioNumber}`,
          body: message,
          to: `whatsapp:${userData.phoneNumber}`
        }).catch(e => console.log("WhatsApp failed (possibly sandbox issue):", e.message));

        await doc.ref.update({ notifiedServer: true });
      }
    }

    // 2. Process Weekly Goals (Lembretes)
    const goalsSnap = await db.collection("weeklyGoals")
      .where("targetDate", "==", todayDate)
      .where("reminderTime", "==", currentTime)
      .where("completed", "==", false)
      .where("notifiedServer", "!=", true)
      .get();

    for (const doc of goalsSnap.docs) {
      const goal = doc.data();
      // Check if it's for today (weekStartDate ensures it's current week, we notify daily at this time if not completed or check creation date)
      // For simplicity, we notify once per day at the set time
      const userDoc = await db.collection("users").doc(goal.userId).get();
      const userData = userDoc.data();

      if (userData?.phoneNumber) {
        const message = `Aviso do MaxFlow: Lembrete importante - "${goal.title}"`;
        
        await client.calls.create({
          twiml: `<Response><Say voice="alice">${message}</Say></Response>`,
          to: userData.phoneNumber,
          from: twilioNumber,
        });

        await client.messages.create({
          from: `whatsapp:${twilioNumber}`,
          body: message,
          to: `whatsapp:${userData.phoneNumber}`
        }).catch(() => {});

        await doc.ref.update({ notifiedServer: true });
      }
    }
  } catch (error) {
    console.error("Error in reminder cron:", error);
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
