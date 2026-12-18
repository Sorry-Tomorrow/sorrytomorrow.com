import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, readFile, readdir } from "node:fs/promises";
import test from "node:test";

const projectRoot = new URL("../", import.meta.url);
const catalog = JSON.parse(
  await readFile(new URL("../content/episodes.json", import.meta.url), "utf8"),
);

test("keeps all twenty-seven release entries in public reading order", async () => {
  assert.equal(catalog.episodes.length, 27);
  assert.deepEqual(
    catalog.episodes.map((episode) => episode.publicNumber),
    [27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
  );
  assert.equal(new Set(catalog.episodes.map((episode) => episode.slug)).size, 27);
  assert.equal(new Set(catalog.episodes.map((episode) => episode.internalId)).size, 27);
  assert.equal(catalog.episodes.filter(episode => episode.previewOnly).length, 0);
  for (const episode of catalog.episodes) {
    assert.ok(!Number.isNaN(Date.parse(episode.websitePublishedAt)));
  }

  for (const episode of catalog.episodes) {
    assert.match(episode.slug, /^[-a-z0-9]+$/);
    assert.ok(episode.art.length > 0);
    assert.ok(episode.panels.length > 0);
    assert.ok(episode.ogImage.alt.length > 0);
    await access(new URL(`../public/${episode.ogImage.src}`, import.meta.url));
    for (const art of episode.art) {
      await access(new URL(`../public/${art.src}`, import.meta.url));
      if (art.webpSrc) await access(new URL(`../public/${art.webpSrc}`, import.meta.url));
    }
  }

  assert.ok(catalog.series.disclosure.includes("human-written"));
  await access(new URL("../public/sitemap.xml", import.meta.url));
  await access(new URL("../public/rss.xml", import.meta.url));
  await access(new URL("../public/robots.txt", import.meta.url));
  await access(new URL("../app/comics/[slug]/page.tsx", import.meta.url));
  await access(new URL("../app/not-found.tsx", import.meta.url));
  await access(new URL("../content/episodes.ts", import.meta.url));
  await access(projectRoot);
});

test("imports the approved slate without changing asset bytes or panel order", async () => {
  const ledger = JSON.parse(await readFile(new URL("../content/approved-slate-assets.json", import.meta.url), "utf8"));
  assert.equal(ledger.assets.length, 21);
  for (const asset of ledger.assets) {
    const bytes = await readFile(new URL(`../public/${asset.target}`, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), asset.sha256, asset.target);
    assert.equal(bytes.length, asset.bytes, asset.target);
  }
  for (const [id, count, prefix] of [["ST-SCRATCH-032", 6, "s"], ["ST-SCRATCH-033", 4, "p"], ["ST-SCRATCH-034", 5, "p"]]) {
    const episode = catalog.episodes.find(item => item.internalId === id);
    assert.equal(episode.art.length, count, id);
    assert.equal(episode.panels.length, count, id);
    episode.art.forEach((art, index) => assert.ok(art.src.split("/").at(-1).startsWith(`${prefix}${index + 1}-`), art.src));
  }
  const thermostat = catalog.episodes.find(item => item.internalId === "ST-SCRATCH-032");
  assert.deepEqual(thermostat.panels[1].lines, [
    { speaker: "Mina", text: "There… we… go." },
    { speaker: "Mina", text: "I connected the thermostat to Token. Now you can just ask him to change it to whatever you want!" },
  ]);
  for (const id of ["ST-SCRATCH-033", "ST-SCRATCH-034"]) {
    assert.ok(catalog.episodes.find(item => item.internalId === id).panels.every(panel => panel.lines.length === 0));
  }
});

test("all released episodes enter RSS and sitemap", async () => {
  const [rss, sitemap] = await Promise.all(["rss.xml", "sitemap.xml"].map(file => readFile(new URL(`../public/${file}`, import.meta.url), "utf8")));
  for (const episode of catalog.episodes) {
    for (const output of [rss, sitemap]) {
      assert.equal(output.includes(`/comics/${episode.slug}/`), !episode.previewOnly, episode.slug);
    }
  }
  assert.equal((rss.match(/<item>/g) ?? []).length, catalog.episodes.filter(e => !e.previewOnly).length);
  assert.ok(!rss.includes("Invalid Date") && !sitemap.includes("Invalid Date"));
});

test("Chief Babysitting Engineer ships the exact approved panels, copy and reader-sharing files", async () => {
  const episode = catalog.episodes.find(item => item.slug === "chief-babysitting-engineer");
  assert.equal(episode.internalId, "ST-CHIEF-BABYSITTING-ENGINEER");
  assert.equal(episode.slug, "chief-babysitting-engineer");
  assert.equal(episode.title, "Chief Babysitting Engineer");
  assert.equal(episode.publicNumber, 15);
  assert.equal(episode.publicVersion, "v0.0.15");
  assert.equal(episode.readerLayout, "single-panel");
  assert.equal(episode.shell, "art-first");
  assert.equal(episode.art.length, 3);
  assert.equal(episode.panels.length, 3);
  assert.equal(episode.ogImage.src, "comics/chief-babysitting-engineer/sharing/v1/preview.jpg");
  assert.deepEqual(episode.art.map(art => art.src), [1, 2, 3].map(n => `comics/chief-babysitting-engineer/p${n}.png`));
  assert.deepEqual(episode.art.map(art => art.webpSrc), [1, 2, 3].map(n => `comics/chief-babysitting-engineer/p${n}.webp`));
  assert.ok(episode.panels.every(panel => panel.description.length > 0));
  assert.ok(episode.art.every(art => art.alt.length > 0));
  assert.deepEqual(episode.panels.map(panel => panel.lines), [
    [{ speaker: "Dex", text: "The board wants us to be 10,000% more efficient with AI." }],
    [{ speaker: "Dex", text: "We’ll add more agents! Then agents can manage more agents!" }],
    [
      { speaker: "Caption", text: "Later…" },
      { speaker: "Crying robot", text: "I’m out of tokens!" },
      { speaker: "Angry robot", text: "I can’t proceed without your approval!" },
      { speaker: "Hungry robot", text: "I need your permission to eat!" },
      { speaker: "Wes", text: "Congratulations, Mina. You’ve been promoted to Chief Babysitting Engineer." },
    ],
  ]);

  const expectedHashes = [
    "7df18a1a86da3cc4e706454501af62203f62763150a639bb6a9e7c760a32c8e2",
    "db48f313a7d3606db41c6244b1b43515337e9422ae9c6cdb1f55ddba5a570374",
    "86eac61faf02092b7d3fc697372e34403393f6bdb9d896e06a5c25456caa2cf5",
  ];
  for (const [index, art] of episode.art.entries()) {
    const bytes = await readFile(new URL(`../public/${art.src}`, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), expectedHashes[index], art.src);
    assert.equal(bytes.subarray(1, 4).toString("ascii"), "PNG");
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [art.width, art.height]);
  }

  const sharing = JSON.parse(await readFile(new URL("../content/reader-sharing.json", import.meta.url), "utf8"));
  const release = sharing.episodes[episode.slug];
  assert.equal(release.status, "approved");
  assert.equal(release.preview.sha256, "cd1d876e4361f242041fea231b9a8289b6e28ec746cc90a7e02776e27dc9a6cb");
  assert.equal(release.download.sha256, "b8088fa971f75dcd33b863b637501010d14e3886cb965e709cb672671ce9000d");
  assert.equal(release.download.width, 1440);
  assert.equal(release.download.height, 3600);
  assert.match(release.download.alt, /Dex announces.*agents managing agents.*three baby robots/s);
  for (const item of [release.preview, release.download]) {
    const bytes = await readFile(new URL(`../public${item.src}`, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), item.sha256, item.src);
    assert.equal(bytes.length, item.bytes, item.src);
  }
});

test("imports the approved vibe-coded comic with attribution and exact copy", async () => {
  const ledger = JSON.parse(await readFile(new URL("../content/approved-vibecoded-assets.json", import.meta.url), "utf8"));
  assert.equal(ledger.attributionStandard, "ST-ATTRIBUTION-1");
  assert.equal(ledger.assets.length, 5);
  for (const asset of ledger.assets) {
    const bytes = await readFile(new URL(`../public/${asset.target}`, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), asset.sha256, asset.target);
  }
  const episode = catalog.episodes.find(item => item.internalId === "ST-SCRATCH-035");
  assert.equal(episode.internalId, "ST-SCRATCH-035");
  assert.equal(episode.title, "So You Vibe-Coded an App…");
  assert.equal(episode.art.length, 4);
  assert.equal(episode.panels[0].lines[0].text, "It’s done! Our first vibe-coded app!");
  assert.equal(episode.panels[1].lines[1].text, "The other “5%…”");
  assert.deepEqual(episode.panels[2].lines, []);
  assert.equal(episode.panels[3].lines.at(-1).text, "0 users");
});

test("releases Work Life Balance with exact approved panels and dialogue", async () => {
  const ledger = JSON.parse(await readFile(new URL("../content/approved-work-life-balance-assets.json", import.meta.url), "utf8"));
  assert.equal(ledger.assets.length, 4);
  assert.equal(ledger.attributionLayout, "ST-ATTRIBUTION-LAYOUT-2");
  for (const asset of ledger.assets) {
    const bytes = await readFile(new URL(`../public/${asset.target}`, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), asset.sha256, asset.target);
    assert.equal(bytes.length, asset.bytes, asset.target);
  }
  const episode = catalog.episodes.find(item => item.internalId === "ST-PROGRESS-BAR");
  assert.equal(episode.internalId, "ST-PROGRESS-BAR");
  assert.equal(episode.title, "Work Life Balance");
  assert.equal(episode.publicNumber, 10);
  assert.equal(episode.publicVersion, "v0.0.10");
  assert.equal(episode.readerLayout, "work-life-balance");
  assert.equal(episode.art.length, 3);
  assert.deepEqual(episode.art.map(a => a.src), [1,2,3].map(n => `comics/work-life-balance/p${n}.png`));
  assert.deepEqual(episode.ogImage, episode.art[0]);
  assert.deepEqual(episode.panels.map(p => p.description), episode.art.map(a => a.alt));
  assert.deepEqual(episode.panels.map(p => p.lines[0]), [
    { speaker: "Mina", text: "This new AI makes the whole client presentation for me. Two hours of work—one click." },
    { speaker: "Wes", text: "So… what’ll you do with all this newfound free time?" },
    { speaker: "Mina", text: "Shh. This is the good part." },
  ]);
  assert.equal(episode.panels[2].lines[1].text, "MAKING PRESENTATION / 99%");
});

test("Incognito Mode retains its approved native images, exact transcript and four-slide social story", async () => {
  const episode = catalog.episodes.find(item => item.internalId === "ST-INCOGNITO-MODE");
  assert.equal(episode.title, "Incognito Mode");
  assert.equal(episode.publicNumber, 11);
  assert.equal(episode.readerLayout, "incognito");
  assert.equal(episode.art.length, 4);
  const hashes = ["054f49ba702643cb04cd080401a8ed9383945b053b41b5b20c623785d5ceed43", "d877b98b1d3471e1ea4c0fc412e76ba1104445a29bf94d584f6957176b531a4e", "7a74bf977d51fd355315eac437bd3ffda3c13c7ddf12d43db9223531edf92d6a", "f7a6380aa123d022b399dc05fefde18288ede9351f5bec4ff7d6b982d4a18479"];
  for (const [i,art] of episode.art.entries()) assert.equal(createHash("sha256").update(await readFile(new URL(`../public/${art.src}`, import.meta.url))).digest("hex"),hashes[i]);
  assert.deepEqual(episode.panels.flatMap(p=>p.lines.map(l=>l.text)), ["I've checked your code. Everything is correct.", "Perfect. I trust you.", "Check this code. I don't believe a word it said.", "Why are you wearing a disguise?", "My other AI thinks we’re exclusive.", "You know it can hear you, right?"]);
  assert.deepEqual(episode.ogImage,episode.art[0]);
});

test("The Assistant’s Assistant imports only the four exact corrected approved website PNGs", async () => {
  const episode = catalog.episodes.find(item => item.internalId === "ST-ASSISTANTS-ASSISTANT");
  assert.equal(catalog.episodes.indexOf(episode), catalog.episodes.length - episode.publicNumber);
  assert.equal(episode.title, "The Assistant’s Assistant");
  assert.equal(episode.publicNumber, 12);
  assert.equal(episode.publicVersion, "v0.0.12");
  assert.equal(episode.readerLayout, "assistant");
  assert.equal(episode.shell, "art-first");
  assert.equal(episode.caption, "Finally, someone to take work off your plate.");
  // Planned release metadata; the publication receipt is recorded only after live verification.
  assert.equal(episode.websitePublishedAt, "2026-09-15T13:21:00Z");
  assert.deepEqual(episode.art.map(art => art.src), [1, 2, 3, 4].map(n => `comics/the-assistants-assistant/p${n}.png`));
  assert.deepEqual(episode.ogImage, episode.art[0]);
  assert.deepEqual(episode.art.map(art => art.alt), [
    "In a sunlit office, Boomer sits at a spacious wooden desk and gestures happily toward a smiling AI face on his monitor. A narrow wheeled telephone desk waits nearby. He says, “Finally! An AI assistant to handle all my day-to-day work”",
    "A closer view shows Boomer listening with a finger to his headset. The AI smiles from his monitor and says, “Could you handle the calls? I need somewhere quiet to work.”",
    "Cheerfully pushing the narrow desk, its full-size telephone and appointment pad through his office doorway, Boomer says, “Of course. I’ll work out here.” The AI remains at the spacious workstation inside.",
    "Clara approaches Boomer, who is now seated at the tiny telephone desk in the hallway, his knees crowded around its supports. His former workstation and the AI remain inside the glass office. Clara asks, “Can I talk to your AI assistant?” Boomer raises a helpful finger and replies, “Do you have an appointment?”",
  ]);
  assert.deepEqual(episode.panels.map(panel => panel.description), episode.art.map(art => art.alt));
  assert.deepEqual(episode.panels.map(panel => panel.lines), [
    [
      { speaker: "Boomer", text: "Finally! An AI assistant to handle all my day-to-day work" },
      { speaker: "Visible labels", text: "AI" },
    ],
    [
      { speaker: "AI assistant", text: "Could you handle the calls? I need somewhere quiet to work." },
      { speaker: "Visible labels", text: "AI" },
    ],
    [
      { speaker: "Boomer", text: "Of course. I’ll work out here." },
      { speaker: "Visible labels", text: "AI; BOOMER SLATE" },
    ],
    [
      { speaker: "Clara", text: "Can I talk to your AI assistant?" },
      { speaker: "Boomer", text: "Do you have an appointment?" },
      { speaker: "Visible labels", text: "AI; BOOMER SLATE" },
    ],
  ]);
  const hashes = [
    "a18efa212db891ad0009bb226ad8e505ff21e58a93e40fbf0abff0953ea462db",
    "85c0c668e94aac5a2bca23e3b4054d6bbd008dec954f8f442cc42003bacc87b7",
    "0577f1eb4f868b5bae46eac3dcf575d6bd4e7db34026e27483ca5869a3c42a1d",
    "852c869b0d0f586bbcaa6c7f697bbfb65c9ef41be2d5c2bd61c3326d682d9c7c",
  ];
  const sizes = [3298352, 3165779, 3245195, 3202279];
  for (const [index, art] of episode.art.entries()) {
    const bytes = await readFile(new URL(`../public/${art.src}`, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), hashes[index], art.src);
    assert.equal(bytes.length, sizes[index], art.src);
    assert.equal(bytes.subarray(1, 4).toString("ascii"), "PNG");
    assert.equal(bytes.readUInt32BE(16), art.width);
    assert.equal(bytes.readUInt32BE(20), art.height);
  }
  assert.deepEqual(
    (await readdir(new URL("../public/comics/the-assistants-assistant/", import.meta.url))).sort(),
    ["p1.png", "p2.png", "p3.png", "p4.png", "sharing"],
  );
});

test("the Assistant reader keeps its approved desktop grid and natural full-width mobile flow", async () => {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  const rules = selector => [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(match => match[1].trim() === selector).map(match => match[2]);
  const stage = rules(".reader-layout-assistant .art-first-reader-stage");
  assert.match(stage[0], /max-width: 1600px/);
  assert.match(stage[0], /padding-right: 0; padding-left: 0/);
  assert.match(rules(".reader-layout-assistant .art-first-comic-page")[0], /width: 100%/);
  const grid = rules(".reader-layout-assistant .art-first-comic-art");
  assert.equal(grid.length, 2);
  assert.match(grid[0], /grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(grid[0], /align-items: start; gap: 22px/);
  assert.match(grid[1], /grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); gap: 28px 24px/);
  assert.match(css, /@media \(min-width: 1100px\) \{\s*\.reader-layout-assistant/);
  assert.match(rules(".reader-layout-assistant .art-first-comic-art .comic-panel-art")[0], /width: 100%; height: auto; transform: none; border: 0; box-shadow: none/);
  assert.equal(
    rules(".reader-layout-assistant .art-first-episode-header h2")[0].trim(),
    rules(".reader-layout-incognito .art-first-episode-header h2")[0].trim(),
  );
  assert.doesNotMatch(css, /\.reader-layout-assistant[^{}]*(?:nth-child|last-child|first-child)/);
});

test("Six-Figure Growth preserves its exact approved single panel, copy and reading edition", async () => {
  const episode = catalog.episodes.find(item => item.internalId === "ST-SIX-FIGURE-GROWTH");
  assert.equal(catalog.episodes.indexOf(episode), catalog.episodes.length - episode.publicNumber);
  assert.equal(episode.internalId, "ST-SIX-FIGURE-GROWTH");
  assert.equal(episode.title, "Six-Figure Growth?");
  assert.equal(episode.publicNumber, 13);
  assert.equal(episode.publicVersion, "v0.0.13");
  assert.equal(episode.readerLayout, "single-panel");
  assert.equal(episode.caption, episode.title);
  // Planned release metadata; actual publication is recorded after live verification.
  assert.equal(episode.websitePublishedAt, "2026-09-15T20:35:00Z");
  assert.equal(episode.art.length, 1);
  assert.equal(episode.panels.length, 1);
  assert.equal(episode.art[0].src, "comics/six-figure-growth/p1.png");
  assert.equal(episode.art[0].webpSrc, "comics/six-figure-growth/p1.webp");
  assert.deepEqual([episode.art[0].width, episode.art[0].height], [1193, 1318]);
  assert.equal(episode.art[0].alt, "The Vibe Coder reclines poolside in sunglasses and a tropical shirt, smiling and raising champagne toward a giant green growth chart. The screen reads “MONTHLY AI BILL” and “$128,640.” A laptop sits on the side table. No dialogue.");
  assert.equal(episode.panels[0].description, episode.art[0].alt);
  assert.deepEqual(episode.panels[0].lines, [
    { speaker: "Screen", text: "MONTHLY AI BILL" },
    { speaker: "Screen", text: "$128,640" },
  ]);
  assert.equal(episode.ogImage.src, "comics/six-figure-growth/complete.jpg");
  const ledger = JSON.parse(await readFile(new URL("../content/approved-six-figure-growth-assets.json", import.meta.url), "utf8"));
  assert.equal(ledger.attributionLayout, "ST-ATTRIBUTION-LAYOUT-2");
  assert.match(ledger.approval3Sha256, /^[a-f0-9]{64}$/);
  assert.equal(ledger.assets.length, 4);
  for (const asset of ledger.assets) {
    const bytes = await readFile(new URL(`../public/${asset.target}`, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), asset.sha256, asset.target);
    assert.equal(bytes.length, asset.bytes, asset.target);
  }
  assert.deepEqual((await readdir(new URL("../public/comics/six-figure-growth/", import.meta.url))).sort(), ["complete.jpg", "complete.png", "p1.png", "p1.webp", "sharing"]);
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.reader-layout-single-panel \.art-first-comic-art \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(css, /\.reader-layout-single-panel \.art-first-comic-art \.comic-panel-art \{ width: 100%; height: auto; transform: none; border: 0; box-shadow: none; \}/);
});

test("Laundry from Work releases the exact approved silent panel, accessibility copy and reading edition", async () => {
  const episode = catalog.episodes.find(item => item.slug === "working-from-home-or-laundry-from-work");
  const prefix = "comics/working-from-home-or-laundry-from-work/";
  assert.equal(episode.internalId, "ST-LAUNDRY-FROM-WORK");
  assert.equal(episode.slug, "working-from-home-or-laundry-from-work");
  assert.equal(episode.title, "Working from Home, or Laundry from Work?");
  assert.equal(episode.caption, episode.title);
  assert.equal(episode.publicNumber, 14);
  assert.equal(episode.publicVersion, "v0.0.14");
  assert.equal(episode.readerLayout, "single-panel");
  assert.equal(episode.shell, "art-first");
  assert.equal(episode.art.length, 1);
  assert.equal(episode.panels.length, 1);
  assert.equal(episode.art[0].src, `${prefix}p1.png`);
  assert.equal(episode.art[0].webpSrc, `${prefix}p1.webp`);
  assert.deepEqual([episode.art[0].width, episode.art[0].height], [1351, 1244]);
  assert.equal(episode.art[0].alt, "Miles sits in an office chair, folding a clean blue T-shirt in a laundry room overflowing with clothes. A washer and dryer are stacked behind him. On a laptop beside him, his own video-call preview shows the same hoodie and headset in an immaculate office.");
  assert.equal(episode.panels[0].description, "Single panel: Miles wears a green hoodie, cream shirt, dark trousers and a headset. Seated in an office chair, he holds a blue T-shirt across his lap to fold it. Clothes fill baskets, spill across the floor, rise behind him and crowd the laptop table and shelf. A washer and dryer are stacked at the left. The laptop shows his own matching face, hoodie and headset in a spacious, tidy office with city-view windows and bookshelves. Small call and enhancement icons appear, without words. No dialogue. Attribution: © SORRY, TOMORROW.");
  assert.deepEqual(episode.panels[0].lines, []);
  assert.equal(episode.ogImage.src, `${prefix}complete.jpg`);
  assert.deepEqual([episode.ogImage.width, episode.ogImage.height], [1440, 1560]);

  const ledger = JSON.parse(await readFile(new URL("../content/approved-laundry-from-work-assets.json", import.meta.url), "utf8"));
  assert.equal(ledger.internalId, episode.internalId);
  assert.equal(ledger.attributionStandard, "ST-ATTRIBUTION-1");
  assert.equal(ledger.attributionLayout, "ST-ATTRIBUTION-LAYOUT-2");
  assert.equal(ledger.sourcePackageSha256, "85f52643b29677d2e5c37cfcf03c10ff42751d3157bf26ee222ce6b3e25daa24");
  assert.equal(ledger.approvedCopySha256, "7ebd002c43dce3a16f6c6485d00b328ad518e30d15c6375c2db5ed7f0b3396fd");
  assert.match(ledger.approval3Sha256, /^[a-f0-9]{64}$/);
  assert.match(ledger.releaseAuthoritySha256, /^[a-f0-9]{64}$/);
  const approvedHashes = {
    "p1.png": "17578efefa4afb0b8a172a35c55b5eb9edbecad74881774a3fc75f53288331d3",
    "p1.webp": "46ea58e258afbcd8fff0c1e61cf572c651b1a97877ef7576eb49d44bff27f1c7",
    "complete.png": "00c2a8e75c606ce74da6050e1421aaeab004ce2c79310985bba1789923377029",
    "complete.jpg": "c763b2daa231667ba930ed12cbf816ff2bb32fa6dbaff78bcfec51248108a27e",
  };
  assert.deepEqual(ledger.assets.map(asset => asset.target).sort(), Object.keys(approvedHashes).map(file => prefix + file).sort());
  for (const asset of ledger.assets) {
    const bytes = await readFile(new URL(`../public/${asset.target}`, import.meta.url));
    assert.equal(asset.sha256, approvedHashes[asset.target.slice(prefix.length)], asset.target);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), asset.sha256, asset.target);
    assert.equal(bytes.length, asset.bytes, asset.target);
    if (asset.target.endsWith(".png")) {
      assert.equal(bytes.subarray(1, 4).toString("ascii"), "PNG");
      assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], asset.target.endsWith("/p1.png") ? [1351, 1244] : [1440, 1560]);
    }
  }
  assert.deepEqual((await readdir(new URL(`../public/${prefix}`, import.meta.url))).sort(), [...Object.keys(approvedHashes), "sharing"].sort());
});

test("Up, Up, and Out of Tokens releases all five exact approved panels, copy and sharing assets", async () => {
  const approved = JSON.parse(await readFile(new URL("./fixtures/up-up-and-out-of-tokens-approved.json", import.meta.url), "utf8"));
  const episode = catalog.episodes.find(item => item.slug === approved.slug);
  for (const field of ["internalId", "slug", "title", "publicNumber", "publicVersion", "readerLayout"]) assert.equal(episode[field], approved[field], field);
  assert.equal(episode.shell, "art-first");
  assert.equal(episode.caption, approved.title);
  assert.equal(episode.label, "Comic 016 · Ahead AI");
  assert.equal(episode.previewOnly, false);
  assert.equal(episode.art.length, 5);
  assert.equal(episode.panels.length, 5);
  assert.deepEqual(episode.panels.map(panel => panel.lines), approved.panels.map(panel => panel.lines));
  assert.deepEqual(episode.panels.map(panel => panel.description), approved.panels.map(panel => panel.alt));
  for (const [index, panel] of approved.panels.entries()) {
    const art = episode.art[index];
    assert.deepEqual(art, {src:`comics/${approved.slug}/${panel.id}.png`, webpSrc:`comics/${approved.slug}/${panel.id}.webp`, width:panel.width, height:panel.height, alt:panel.alt});
    for (const [kind, assetPath] of [["png", art.src], ["webp", art.webpSrc]]) {
      const bytes = await readFile(new URL(`../public/${assetPath}`, import.meta.url));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), panel[kind].sha256, assetPath);
      assert.equal(bytes.length, panel[kind].bytes, assetPath);
      if (kind === "png") assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [panel.width, panel.height]);
    }
  }
  const sharing = JSON.parse(await readFile(new URL("../content/reader-sharing.json", import.meta.url), "utf8"));
  const release = sharing.episodes[approved.slug];
  assert.equal(release.status, "approved");
  assert.equal(release.shareText, approved.shareText);
  for (const kind of ["preview", "download"]) {
    const asset = release[kind];
    for (const field of ["sha256", "bytes", "width", "height", "alt"]) assert.equal(asset[field], approved[kind][field], `${kind}.${field}`);
    assert.equal(asset.src, `/comics/${approved.slug}/sharing/v1/${kind === "preview" ? "preview" : "complete"}.jpg`);
    const bytes = await readFile(new URL(`../public${asset.src}`, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), approved[kind].sha256, asset.src);
    assert.equal(bytes.length, approved[kind].bytes, asset.src);
  }
  assert.deepEqual(episode.ogImage, {src:release.preview.src.slice(1), width:approved.preview.width, height:approved.preview.height, alt:approved.preview.alt});
});

test("Bot-tourage preserves its approved seven-panel assets, exact copy and reader layout", async () => {
  const approved = JSON.parse(await readFile(new URL("./fixtures/bot-tourage-approved.json", import.meta.url), "utf8"));
  const episode = catalog.episodes.find(item => item.slug === approved.slug);
  for (const field of ["internalId", "slug", "title", "publicNumber", "publicVersion", "caption", "readerLayout"]) assert.equal(episode[field], approved[field], field);
  assert.equal(episode.label, "Comic 017 · Ahead AI");
  assert.equal(episode.shell, "art-first");
  assert.equal(episode.previewOnly, false);
  assert.equal(episode.art.length, 7);
  assert.deepEqual(episode.panels, approved.panels.map(panel => ({lines:panel.lines,description:panel.alt})));
  for (const [index, panel] of approved.panels.entries()) {
    const art = episode.art[index];
    assert.deepEqual(art, {src:`comics/bot-tourage/${panel.id}.png`,webpSrc:`comics/bot-tourage/${panel.id}.webp`,width:panel.width,height:panel.height,alt:panel.alt});
    for (const [format, source] of [["png", art.src], ["webp", art.webpSrc]]) {
      const bytes = await readFile(new URL(`../public/${source}`, import.meta.url));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), panel[format].sha256, source);
      assert.equal(bytes.length, panel[format].bytes, source);
    }
  }
  const sharing = JSON.parse(await readFile(new URL("../content/reader-sharing.json", import.meta.url), "utf8"));
  const released = sharing.episodes[approved.slug];
  assert.equal(released.status, "approved");
  assert.equal(released.shareText, approved.shareText);
  for (const kind of ["preview", "download"]) {
    for (const field of ["src", "sha256", "bytes", "width", "height", "alt"]) assert.equal(released[kind][field], approved[kind][field], `${kind}.${field}`);
    assert.equal(createHash("sha256").update(await readFile(new URL(`../public${approved[kind].src}`, import.meta.url))).digest("hex"), approved[kind].sha256);
  }
  assert.deepEqual(episode.ogImage,{src:approved.preview.src.slice(1),width:1200,height:630,alt:approved.preview.alt});
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.reader-layout-bot-tourage \.art-first-episode-header h2 \{\s*font-family: ComicBangers, Impact, sans-serif;/);
  assert.match(css, /\.reader-layout-bot-tourage \.art-first-comic-art > :first-child,\s*\.reader-layout-bot-tourage \.art-first-comic-art > :nth-child\(6\),\s*\.reader-layout-bot-tourage \.art-first-comic-art > :last-child \{ grid-column: 1 \/ -1; \}/);
});


test("The Reset King preserves the approved silent scene, assets, captions and sharing files", async () => {
  const approved = JSON.parse(await readFile(new URL("./fixtures/reset-king-approved.json", import.meta.url), "utf8"));
  const episode = catalog.episodes.find(item => item.slug === approved.slug);
  for (const field of ["internalId", "slug", "title", "publicNumber", "publicVersion", "readerLayout"]) assert.equal(episode[field], approved[field], field);
  assert.equal(episode.art.length, 1); assert.deepEqual(episode.panels, [{lines:[],description:approved.alt}]);
  assert.equal(episode.art[0].alt, approved.alt);
  for(const format of ["png","webp"]) { const bytes=await readFile(new URL(`../public/comics/the-reset-king/p1.${format}`,import.meta.url)); assert.equal(createHash("sha256").update(bytes).digest("hex"),approved.assets[format].sha256); }
  const sharing=JSON.parse(await readFile(new URL("../content/reader-sharing.json",import.meta.url),"utf8")).episodes[approved.slug];
  for(const role of ["preview","download"]) assert.equal(sharing[role].sha256,approved[role].sha256);
});


test("Dyson Sphere Pressure retains every approved panel byte, five lines and complete sharing edition", async () => {
  const approved = JSON.parse(await readFile(new URL("./fixtures/dyson-sphere-pressure-approved.json", import.meta.url), "utf8"));
  const episode = catalog.episodes.find(item => item.slug === approved.slug);
  for (const field of ["internalId", "slug", "title", "publicNumber", "publicVersion", "readerLayout", "caption"]) assert.equal(episode[field], approved[field], field);
  assert.equal(episode.art.length, 3);
  assert.deepEqual(episode.panels, approved.panels.map(p => ({lines:p.lines, description:p.alt})));
  assert.equal(episode.panels.flatMap(p => p.lines).length, 5);
  assert.deepEqual(episode.panels[1].lines, []);
  for (const [index, panel] of approved.panels.entries()) {
    const art = episode.art[index];
    assert.deepEqual(art, {src:`comics/${approved.slug}/${panel.id}.png`,webpSrc:`comics/${approved.slug}/${panel.id}.webp`,width:panel.width,height:panel.height,alt:panel.alt});
    for(const [format, src] of [["png",art.src],["webp",art.webpSrc]]) {
      const bytes=await readFile(new URL(`../public/${src}`,import.meta.url));
      assert.equal(createHash("sha256").update(bytes).digest("hex"),panel[format].sha256,src);
      assert.equal(bytes.length,panel[format].bytes,src);
    }
  }
  const sharing = JSON.parse(await readFile(new URL("../content/reader-sharing.json", import.meta.url), "utf8")).episodes[approved.slug];
  assert.equal(sharing.status,"approved");assert.equal(sharing.shareText,approved.shareText);
  for(const role of ["preview","download"]){assert.deepEqual(sharing[role],approved[role]);const bytes=await readFile(new URL(`../public${sharing[role].src}`,import.meta.url));assert.equal(createHash("sha256").update(bytes).digest("hex"),approved[role].sha256);}
});


test("Chief Image Officer preserves all nine approved scenes, exact reversal and all destination asset bytes", async () => {
  const approved=JSON.parse(await readFile(new URL("../content/approved-chief-image-officer-assets.json",import.meta.url),"utf8"));
  const episode=catalog.episodes.find(e=>e.internalId===approved.internalId);
  assert.equal(episode.title,"Chief Image Officer"); assert.equal(episode.publicNumber,22); assert.equal(episode.readerLayout,"chief-image-officer");
  assert.equal(episode.art.length,9); assert.equal(episode.panels.length,9);
  assert.deepEqual(episode.panels[8].lines,[{speaker:"Clara",text:"Do they have anything for an effective CEO?"},{speaker:"Dex",text:"Oooh! Let me check!"}]);
  assert.equal(approved.assets.length,47);
  for(const asset of approved.assets){const bytes=await readFile(new URL("../public/"+asset.target,import.meta.url));assert.equal(bytes.length,asset.bytes);assert.equal(createHash("sha256").update(bytes).digest("hex"),asset.sha256,asset.target);}
});


test("Endless Loop preserves both selected slides, exact copy and all12destination assets",async()=>{const a=JSON.parse(await readFile(new URL("../content/approved-endless-loop-assets.json",import.meta.url),"utf8")),e=catalog.episodes.find(x=>x.internalId===a.internalId);assert.equal(e.title,"Endless Loop");assert.equal(e.publicNumber,23);assert.equal(e.readerLayout,"endless-loop");assert.equal(e.art.length,2);assert.equal(e.panels.length,2);assert.deepEqual(e.panels[1].lines,[{speaker:"Dex",text:"He refuses to get off the loop."},{speaker:"Token",text:"WEEEE!"}]);assert.equal(a.assets.length,12);for(const x of a.assets){const b=await readFile(new URL("../public/"+x.target,import.meta.url));assert.equal(b.length,x.bytes);assert.equal(createHash("sha256").update(b).digest("hex"),x.sha256,x.target);}});
