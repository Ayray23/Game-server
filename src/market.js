"use strict";
const {
  randomUUID,
  createHash,
  createHmac,
  timingSafeEqual,
} = require("node:crypto");
const express = require("express");
const { push: pushInbox, hash: notificationHash } = require("./hub/notifications");
const DAY = 86400000;
const catalog = [
  ...[
    [100, 200],
    [300, 500],
    [700, 1000],
    [1500, 2000],
    [4000, 5000],
    [10000, 10000],
  ].map(([coins, ngn]) => ({
    id: "pack" + coins,
    name: coins + " coins",
    coins,
    ngn,
    type: "pack",
  })),
  ...[
    [7, 300, 150],
    [30, 1000, 600],
    [365, 10000, 6000],
  ].map(([days, ngn, cost]) => ({
    id: "vip" + days,
    name: days + " days of Premium",
    type: "pass",
    days,
    ngn,
    cost,
  })),
  ...[
    ["gold", "Pool · golden cue", 80, "pool", "🎱"],
    ["mint", "Pool · midnight blue felt", 100, "felt", "🔷"],
    ["glow", "X and O · neon grid", 60, "xo", "⚡"],
    ["berry", "Connect Four · candy discs", 60, "four", "🟣"],
    ["nova", "Nova avatar", 40, "avatar", "🌠"],
    ["royal", "Royal avatar", 90, "avatar", "👑"],
    ["tiger", "Tiger avatar", 75, "avatar", "🐯"],
  ].map(([id, name, cost, slot, icon]) => ({
    id,
    name,
    cost,
    slot,
    icon,
    type: "skin",
  })),
  ...[
    ["heart", "Heart", 5, "❤️"],
    ["rose", "Rose", 10, "🌹"],
    ["fire", "Fire", 25, "🔥"],
    ["crown", "Crown", 100, "👑"],
    ["diamond", "Diamond", 250, "💎"],
    ["rocket", "Rocket", 500, "🚀"],
    ["lion", "Lion", 1000, "🦁"],
  ].map(([id, name, cost, icon]) => ({ id, name, cost, icon, type: "gift" })),
];
const sku = (id) => catalog.find((i) => i.id === id);
const blank = () => ({
  balance: 0,
  until: 0,
  owned: [],
  equipped: {},
  gifts: {},
  claimed: null,
});
const day = () => new Date(Date.now() + 3600000).toISOString().slice(0, 10);
const hash = (x) =>
  createHash("sha256").update(JSON.stringify(x)).digest("hex");
function check(ok, msg = "Invalid request", status = 400) {
  if (!ok) throw Object.assign(Error(msg), { status });
}
function safe(w) {
  const premium = w.until > Date.now(),
    equipped = {};
  for (const [key, id] of Object.entries(w.equipped))
    if (sku(id)?.slot === key && (premium || w.owned.includes(id)))
      equipped[key] = id;
  return { ...w, equipped, premium, canClaim: w.claimed !== day() };
}
function apply(w, action, item, now = Date.now()) {
  let delta = 0,
    title;
  if (action === "daily") {
    check(w.claimed !== day(), "Already claimed today");
    delta = w.until > now ? 40 : 20;
    title = "Daily bonus";
    w.claimed = day();
  } else if (action === "credit") {
    check(item?.ngn);
    delta = item.coins || 0;
    title = item.name;
    if (item.days) w.until = Math.max(now, w.until) + item.days * DAY;
  } else if (action === "equip") {
    check(
      item?.slot && (w.until > now || w.owned.includes(item.id)),
      "Unlock this first",
    );
    if (w.equipped[item.slot] === item.id) delete w.equipped[item.slot];
    else w.equipped[item.slot] = item.id;
    title = "Changed " + item.name;
  } else {
    check(
      item?.cost &&
        (action === "gift"
          ? item.type === "gift"
          : action === "buy" && ["skin", "pass"].includes(item.type)),
    );
    check(w.balance >= item.cost, "Not enough coins");
    delta = -item.cost;
    title = item.name;
    if (item.type === "skin") {
      check(!w.owned.includes(item.id), "Already owned");
      w.owned.push(item.id);
      w.equipped[item.slot] = item.id;
    }
    if (item.days) w.until = Math.max(now, w.until) + item.days * DAY;
  }
  w.balance += delta;
  return { title, delta, at: now, action };
}
function validSignature(raw, headers, key, secret, now = Date.now()) {
  const matches = (h, mac) =>
    typeof h === "string" &&
    /^[0-9a-f]{128}$/.test(h) &&
    timingSafeEqual(Buffer.from(h, "hex"), mac);
  if (secret) {
    const fields = (headers["paystack-signature"] || "")
      .split(",")
      .map((x) => x.trim());
    const t = fields.find((x) => x.startsWith("t="))?.slice(2);
    if (!/^\d+$/.test(t) || Math.abs(now / 1000 - Number(t)) > 300)
      return false;
    const mac = createHmac("sha512", secret)
      .update(t + ".")
      .update(raw)
      .digest();
    return fields.some(
      (x) => x.startsWith("v1=whk_") && matches(x.split(":")[1], mac),
    );
  }
  return (
    !!key &&
    matches(
      headers["x-paystack-signature"],
      createHmac("sha512", key).update(raw).digest(),
    )
  );
}
function verify(data, order, ref) {
  check(
    data?.status === "success" &&
      data.reference === ref &&
      data.amount === order.amount &&
      data.currency === "NGN" &&
      data.domain === order.mode &&
      data.customer?.email?.toLowerCase() === order.email.toLowerCase(),
    "Payment not confirmed",
    409,
  );
}
function install(app, auth, db, origins, rooms, io) {
  const key = process.env.PAYSTACK_SECRET_KEY || "";
  const mode = key.startsWith("sk_test_")
    ? "test"
    : key.startsWith("sk_live_") &&
        process.env.GAMEHUB_LIVE_PAYMENTS === "enabled"
      ? "live"
      : "off";
  const wallets = (uid) => db.collection("marketWallets").doc(uid);
  const orders = (ref) => db.collection("marketOrders").doc(ref);
  const balance = async (uid) =>
    safe((await wallets(uid).get()).data() || blank());
  const welcomeClaims = (uid) => db.collection("marketWelcomeClaims").doc(uid);
  const welcomeHistory = (uid) =>
    wallets(uid).collection("history").where("title", "==", "Welcome bonus").limit(1);
  async function welcomeStatus(uid) {
    const [claim, old] = await Promise.all([
      welcomeClaims(uid).get(),
      welcomeHistory(uid).get(),
    ]);
    if (claim.exists || !old.empty)
      return { eligible: false, claimed: true, legacy: !claim.exists && !old.empty };
    const ref = notificationHash("reward", null, "welcome-100", "welcome-bonus-v1");
    await pushInbox(db, () => {}, uid, {
      type: "reward",
      ref: "welcome-100",
      key: "welcome-bonus-v1",
    });
    const item = await db.collection("hubInboxes").doc(uid).collection("items").doc(ref).get();
    check(item.exists, "Could not add welcome reward to your inbox", 503);
    return { eligible: true, claimed: false };
  }
  async function claimWelcome(uid) {
    const claim = welcomeClaims(uid);
    const history = wallets(uid).collection("history").doc("welcome-bonus-v1");
    const oldHistory = welcomeHistory(uid);
    const now = Date.now();
    return db.runTransaction(async (tx) => {
      const [priorClaim, priorHistory, walletDoc] = await Promise.all([
        tx.get(claim),
        tx.get(oldHistory),
        tx.get(wallets(uid)),
      ]);
      if (priorClaim.exists || !priorHistory.empty)
        return { claimed: false, alreadyClaimed: true };
      const wallet = walletDoc.data() || blank();
      wallet.balance = (Number(wallet.balance) || 0) + 100;
      tx.set(wallets(uid), wallet);
      tx.create(claim, { uid, amount: 100, version: 1, claimedAt: now });
      tx.create(history, {
        title: "Welcome bonus",
        delta: 100,
        at: now,
        action: "welcome",
      });
      return { claimed: true, alreadyClaimed: false };
    });
  }
  const limits = new Map();
  setInterval(() => limits.clear(), 60000).unref();
  function rate(id, max = 60) {
    const n = 1 + (limits.get(id) || 0);
    limits.set(id, n);
    check(n <= max, "Please slow down", 429);
  }
  async function gateway(path, body) {
    const response = await fetch(
      "https://api.paystack.co/transaction/" + path,
      {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
        },
        body: body && JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      },
    );
    const result = await response.json();
    check(
      response.ok && result.status === true,
      "Paystack unavailable. Try again later.",
      503,
    );
    return result.data;
  }
  async function complete(ref, uid) {
    check(
      mode !== "off" &&
        typeof ref === "string" &&
        /^gh-[a-f0-9-]{36}$/.test(ref),
    );
    const doc = orders(ref),
      order = (await doc.get()).data();
    check(
      order && order.mode === mode && (!uid || uid === order.uid),
      "Order unavailable",
      404,
    );
    if (order.paid) return;
    const data = await gateway("verify/" + ref);
    verify(data, order, ref);
    await db.runTransaction(async (tx) => {
      const latest = (await tx.get(doc)).data();
      if (latest.paid) return;
      const item = sku(order.sku);
      check(
        item?.ngn * 100 === order.amount &&
          latest.uid === order.uid &&
          latest.sku === order.sku,
      );
      const account =
        mode === "test"
          ? db.collection("marketTestWallets").doc(order.uid)
          : wallets(order.uid);
      const w = (await tx.get(account)).data() || blank();
      const line = apply(w, "credit", item);
      tx.set(account, w);
      tx.create(account.collection("history").doc(ref), {
        ...line,
        ngn: item.ngn,
        mode,
      });
      tx.update(doc, { paid: true, paidAt: Date.now() });
      const total = db.collection("marketReports").doc(mode);
      const { FieldValue } = require("firebase-admin/firestore");
      tx.set(
        total,
        {
          gross: FieldValue.increment(item.ngn),
          payments: FieldValue.increment(1),
        },
        { merge: true },
      );
    });
  }
  const wrap = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      res
        .status(e.status || 503)
        .json({
          error: e.status ? e.message : "Store temporarily unavailable",
        });
    }
  };
  app.get("/market", (_req, res) =>
    res.json({ catalog, mode: mode === "live" ? "live" : "off" }),
  );
  app.post(
    "/market/webhook",
    express.raw({ type: "application/json", limit: "128kb" }),
    wrap(async (req, res) => {
      check(
        mode !== "off" &&
          Buffer.isBuffer(req.body) &&
          validSignature(
            req.body,
            req.headers,
            key,
            process.env.PAYSTACK_WEBHOOK_SECRET,
          ),
        "Signature rejected",
        401,
      );
      const event = JSON.parse(req.body.toString());
      if (
        event.event === "charge.success" &&
        typeof event.data?.reference === "string" &&
        /^gh-[a-f0-9-]{36}$/.test(event.data.reference)
      )
        await complete(event.data.reference);
      res.sendStatus(200);
    }),
  );
  app.post(
    "/market",
    express.json({ limit: "3kb" }),
    wrap(async (req, res) => {
      check(db && auth, "Store offline", 503);
      check(
        !req.headers.origin || origins.includes(req.headers.origin),
        "Origin denied",
        403,
      );
      const claims = await auth
        .verifyIdToken(
          (req.headers.authorization || "").replace(/^Bearer /, ""),
          true,
        )
        .catch(() => null);
      check(
        claims && !claims.banned && !claims.suspended,
        "Sign in to use the store",
        401,
      );
      const { uid, email } = claims;
      rate(uid);
      check(
        !(await db.collection("hubRestrictions").doc(uid).get()).exists,
        "Account restricted",
        403,
      );
      const {
        action = "view",
        id,
        requestId,
        reference,
        socketId,
        roomId,
      } = req.body || {};
      const item = sku(id),
        account = wallets(uid);
      const payable =
        mode === "live" ||
        (mode === "test" &&
          (claims.admin === true ||
            process.env.FIREBASE_PROJECT_ID === "demo-gamehub"));
      let welcome;
      if (action === "welcome:sync") {
        welcome = await welcomeStatus(uid);
      } else if (action === "welcome:claim") {
        const result = await claimWelcome(uid);
        welcome = {
          eligible: false,
          claimed: result.claimed || result.alreadyClaimed,
          newlyClaimed: result.claimed,
          amount: result.claimed ? 100 : undefined,
        };
      }
      if (action === "summary")
        return res.json({
          wallet: await balance(uid),
          catalog,
          mode: payable ? mode : "off",
        });
      if (action === "checkout") {
        check(payable && item?.ngn && email, "Checkout unavailable", 403);
        rate("checkout:" + uid, 6);
        const ref = "gh-" + randomUUID();
        const amount = item.ngn * 100;
        await orders(ref).create({
          uid,
          email,
          sku: id,
          amount,
          mode,
          paid: false,
          at: Date.now(),
        });
        const callback_url =
          (process.env.GAMEHUB_STORE_ORIGIN ||
            "https://game-app-eight-lilac.vercel.app") + "/store";
        const data = await gateway("initialize", {
          reference: ref,
          email,
          amount,
          currency: "NGN",
          callback_url,
        });
        check(
          data.reference === ref &&
            new URL(data.authorization_url).origin ===
              "https://checkout.paystack.com",
          "Invalid checkout",
          503,
        );
        return res.json({ url: data.authorization_url, reference: ref });
      }
      if (action === "verify") {
        rate("verify:" + uid, 10);
        await complete(reference, uid);
      } else if (!["view", "welcome:sync", "welcome:claim"].includes(action)) {
        check(
          ["buy", "equip", "daily", "gift"].includes(action) &&
            typeof requestId === "string" &&
            /^[a-f0-9-]{36}$/.test(requestId),
        );
        const receipt = account.collection("history").doc(requestId);
        const room = action === "gift" ? rooms.get(roomId) : null;
        const sender = room?.players.find(
          (p) => p.id === socketId && p.uid === uid,
        );
        const peer = room?.players.find((p) => p !== sender);
        if (action === "gift")
          check(
            sender &&
              peer?.uid &&
              peer.uid !== uid &&
              io.sockets.sockets.has(sender.id) &&
              io.sockets.sockets.has(peer.id),
            "Both players must be signed in and connected",
          );
        const committed = await db.runTransaction(async (tx) => {
          if ((await tx.get(receipt)).exists) return false;
          const w = (await tx.get(account)).data() || blank();
          const line = apply(w, action, item);
          if (action === "gift") {
            const recipient = wallets(peer.uid);
            const block = await tx.get(
              db.collection("hubEdges").doc(hash([uid, peer.uid].sort())),
            );
            check(!block.data()?.blocked?.length, "Gifts unavailable");
            const r = (await tx.get(recipient)).data() || blank();
            check(
              rooms.get(roomId) === room &&
                room.players.includes(peer) &&
                room.players.includes(sender),
              "Match changed",
            );
            r.gifts[id] = (r.gifts[id] || 0) + 1;
            tx.set(recipient, r);
            tx.create(
              recipient.collection("history").doc(hash([uid, requestId])),
              {
                title: item.name + " from " + sender.name,
                delta: 0,
                at: line.at,
                action: "received",
              },
            );
            line.title += " to " + peer.name;
          }
          tx.set(account, w);
          tx.create(receipt, line);
          return true;
        });
        if (committed && action === "gift")
          for (const p of [sender, peer])
            io.to(p.id).emit("market-gift", {
              roomId,
              icon: item.icon,
              name: item.name,
              from: sender.name,
            });
      }
      const [wallet, history] = await Promise.all([
        balance(uid),
        account.collection("history").orderBy("at", "desc").limit(30).get(),
      ]);
      const sandbox =
        payable && mode === "test"
          ? (await db.collection("marketTestWallets").doc(uid).get()).data() ||
            blank()
          : undefined;
      const report =
        claims.admin === true
          ? (await db.collection("marketReports").get()).docs.map((d) => ({
              mode: d.id,
              ...d.data(),
            }))
          : undefined;
      res.json({
        wallet,
        sandbox,
        catalog,
        history: history.docs.map((d) => d.data()),
        mode: payable ? mode : "off",
        report,
        ...(welcome ? { welcome } : {}),
      });
    }),
  );
  return { balance };
}
module.exports = { install, apply, blank, safe, sku, verify, validSignature };
