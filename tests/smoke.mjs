// Browser smoke test. Serve the repo folder first, then run:
//   BASE_URL=http://localhost:8080/ node tests/smoke.mjs
// Needs the `playwright` package and its Chromium (CI installs both).
// Uses a made-up game only (Sam, Jo, Lee). Never put real names or scores in tests.
import { chromium } from "playwright";

const BASE = process.env.BASE_URL || "http://localhost:8080/";
const failures = [];
const check = (ok, msg) => { if (!ok) failures.push(msg); else console.log("ok  " + msg); };

const GAME = {
  current: {
    id: 1, started: "2026-01-01T00:00:00.000Z", players: ["Sam", "Jo", "Lee"],
    rounds: [
      { pts: [0, 65, 15], made: [true, false, true], dealer: 0 },
      { pts: [10, 0, 50], made: [true, true, false], dealer: 1 },
    ],
    ended: null, dealerSet: null, firstDealer: 0, colors: [0, 1, 2],
  },
  past: [],
};

const browser = await chromium.launch();
const stop = setTimeout(() => { console.error("Smoke test took over 90 seconds; stopping."); process.exit(1); }, 90_000);
try {
  for (const [label, viewport] of [["upright", { width: 390, height: 844 }], ["sideways", { width: 844, height: 390 }]]) {
    for (const scheme of ["light", "dark"]) {
      const ctx = await browser.newContext({ viewport, colorScheme: scheme });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", e => errors.push(String(e)));
      await page.goto(BASE);
      await page.waitForLoadState("load");
      check(errors.length === 0, `${label} ${scheme}: first visit loads with no script errors ${errors.join(" ")}`);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
      check(wide, `${label} ${scheme}: nothing sticks out sideways`);
      await ctx.close();
    }
  }

  // A big game (6 players, long names) fits upright and sideways, with no script errors.
  const BIG = JSON.parse(JSON.stringify(GAME));
  BIG.current.players = ["Samantha-Josephine", "Jo", "Lee", "Kai", "Alexandriaaaaaaaaa", "Max"];
  BIG.current.colors = [0, 1, 2, 3, 4, 5];
  BIG.current.rounds = GAME.current.rounds.map(r => ({ pts: [...r.pts, 5, 0, 10], made: [...r.made, true, true, true], dealer: r.dealer }));
  for (const [label, viewport] of [["upright", { width: 390, height: 844 }], ["sideways", { width: 844, height: 390 }]]) {
    const c = await browser.newContext({ viewport });
    const p = await c.newPage();
    const errs = [];
    p.on("pageerror", e => errs.push(String(e)));
    p.on("console", m => { if (m.type() === "error") errs.push(m.text()); });
    await p.goto(BASE);
    await p.evaluate(g => localStorage.setItem("phase10.v1", JSON.stringify(g)), BIG);
    await p.reload();
    await p.waitForFunction(() => document.body.innerText.includes("Max"));
    const fits = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    check(fits, `${label}: a 6-player game with long names fits without sticking out sideways`);
    check(errs.length === 0, `${label}: no script errors with a big game ${errs.join(" ")}`);
    await c.close();
  }

  // A saved game shows, and backup then restore gives back the same scores.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => {
    window.__shared = [];
    navigator.canShare = d => !!(d && d.files);
    navigator.share = async d => { window.__shared.push(d); };
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  page.on("dialog", d => d.accept());
  await page.goto(BASE);
  await page.evaluate(g => localStorage.setItem("phase10.v1", JSON.stringify(g)), GAME);
  await page.reload();
  const text = await page.evaluate(() => document.body.innerText);
  check(["Sam", "Jo", "Lee"].every(n => text.includes(n)), "a saved game shows every player");

  const version = await page.evaluate(() => APP_VERSION);
  const served = await (await page.request.get(new URL("version.json", BASE).href)).json();
  check(version === served.version, `the page and version.json agree (${version})`);

  await page.evaluate(() => exportData());
  const shared = await page.evaluate(async () => {
    const d = window.__shared[0];
    if (!d) return null;
    return { keys: Object.keys(d).sort(), count: d.files.length, name: d.files[0].name, type: d.files[0].type, body: await d.files[0].text() };
  });
  check(shared && shared.keys.join() === "files", "Back up scores shares the file only (no title or text, which some phones save as a second file)");
  check(shared && shared.count === 1 && /^phase10-backup-\d{4}-\d{2}-\d{2}\.json$/.test(shared.name) && shared.type === "application/json", "the backup is one .json file");

  await page.evaluate(() => localStorage.removeItem("phase10.v1"));
  await page.reload();
  await page.evaluate(body => restoreFromText(body), shared ? shared.body : "");
  const restored = await page.evaluate(() => JSON.parse(localStorage.getItem("phase10.v1")));
  check(JSON.stringify(restored.current.rounds) === JSON.stringify(GAME.current.rounds)
    && JSON.stringify(restored.current.players) === JSON.stringify(GAME.current.players), "restoring the backup gives back the same game");
  check(errors.length === 0, `no script errors during backup and restore ${errors.join(" ")}`);
  await ctx.close();

  // Finishing a game: it is in Past games at once, a fix is followed, and a new game starts at setup.
  const fin = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const f = await fin.newPage();
  const ferrs = [], asked = [];
  f.on("pageerror", e => ferrs.push(String(e)));
  f.on("dialog", d => { asked.push(d.message()); d.accept(); });
  const saved = () => f.evaluate(() => JSON.parse(localStorage.getItem("phase10.v1")));
  const nine = JSON.parse(JSON.stringify(GAME));
  nine.current.rounds = Array.from({ length: 9 }, (_, i) => ({ pts: [0, 50, 60], made: [true, i % 2 === 0, false], dealer: i % 3 }));
  await f.goto(BASE);
  await f.evaluate(g => localStorage.setItem("phase10.v1", JSON.stringify(g)), nine);
  await f.reload();
  const round = async pts => { for (let i = 0; i < 3; i++) await f.fill(`[data-pts="${i}"]`, String(pts[i])); };
  await f.click("#btnRound");
  await f.click('[data-out="0"]');
  await round([0, 50, 50]);
  await f.click("#btnSaveRound");
  let st = await saved();
  check(st.past.length === 1 && st.past[0].rounds.length === 10 && st.past[0].ended, "a won game is in Past games straight away");
  check((await f.innerText(".banner")).includes("Saved in Past games"), "the winner's card says it is saved");
  await f.click("#btnEditRounds"); await f.click('[data-edit="9"]');
  await round([0, 75, 50]);
  await f.click("#btnSaveRound");
  st = await saved();
  check(st.past.length === 1 && st.past[0].rounds[9].pts[1] === 75, "a corrected score is corrected in Past games too, without a second copy");
  await f.click("#btnEditRounds"); await f.click('[data-edit="9"]');
  await round([50, 75, 50]); await f.click('[data-made="0"]');
  await f.click("#btnSaveRound");
  st = await saved();
  check(st.past.length === 0 && st.current.rounds.length === 10 && !st.current.ended, "a fix that undoes the win takes it out of Past games");
  await f.click("#btnEditRounds"); await f.click('[data-edit="9"]');
  await f.click('[data-made="0"]');
  await f.click("#btnSaveRound");
  asked.length = 0;
  await f.click("#btnRound");
  st = await saved();
  check(await f.innerText("#pageTitle") === "New game" && st.current === null && st.past.length === 1, "Start a new game opens setup and clears the finished game");
  check((await f.$$eval("[data-sname]", els => els.map(e => e.value))).join() === "Sam,Jo,Lee", "setup has the same players");
  check(await f.getAttribute('[data-sdeal="1"]', "aria-pressed") === "true", "setup has the next dealer");
  check(asked.length === 0, "nothing is asked when the game is already saved");
  await f.click("#pageBack");
  check((await f.innerText("#main")).includes("Welcome"), "Back from setup leads to the welcome page");
  const backup = JSON.stringify(st);
  await f.evaluate(() => localStorage.removeItem("phase10.v1")); await f.reload();
  await f.evaluate(b => restoreFromText(b), backup);
  check((await saved()).past.length === 1, "a backup with only past games can be restored");
  await f.click("#btnRound"); await f.click("#sStart");
  st = await saved();
  check(st.current.rounds.length === 0 && st.current.players.join() === "Sam,Jo,Lee" && st.past.length === 1, "the new game starts empty and the old one is kept once");
  await f.evaluate(() => { const s = JSON.parse(localStorage.getItem("phase10.v1")); s.current = s.past.shift(); s.current.ended = null; localStorage.setItem("phase10.v1", JSON.stringify(s)); });
  await f.reload();
  check((await saved()).past.length === 1, "a game finished in an older version is filed when the app opens");
  await f.click("#btnMenu"); await f.click("#mPast"); await f.click("[data-past]"); await f.click("#delPast");
  st = await saved();
  check(st.current === null && st.past.length === 0, "deleting the game that just finished removes it for good");
  check(ferrs.length === 0, `no script errors while finishing and starting games ${ferrs.join(" ")}`);
  await fin.close();
} finally {
  clearTimeout(stop);
  await browser.close();
}

if (failures.length) { console.error("\nSmoke test failed:\n- " + failures.join("\n- ")); process.exit(1); }
console.log("\nSmoke test passed.");
