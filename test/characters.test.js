import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test, { after } from 'node:test';
import { createCanvas } from '@napi-rs/canvas';

const dataDir = mkdtempSync(path.join(os.tmpdir(), 'bot-characters-test-'));
const guildId = 'guild-characters-test';

process.env.DISCORD_TOKEN = 'fake';
process.env.DATA_DIR = dataDir;
process.env.GUILD_ID = guildId;
process.env.PANEL_PASSWORD = 'test-panel-password';

mkdirSync(dataDir, { recursive: true });
writeFileSync(
  path.join(dataDir, 'characters.json'),
  JSON.stringify({
    characters: [
      { id: 'alpha', name: 'Alpha', price: 500, series: 'One Piece' },
      { id: 'beta', name: 'Beta', price: 300, series: '' },
      { id: 'archived-one', name: 'Old Hero', price: 100, series: 'Old', archived: true },
    ],
  }),
);

const {
  archiveCharacter,
  characterById,
  characterOwnerCount,
  characterPrice,
  characterRarity,
  grantCharacter,
  ownedCharacterIds,
  purchaseCharacter,
  restoreCharacter,
  revokeCharacter,
  updateCharacter,
} = await import('../src/services/character-store.js');
const {
  buildCharacterEmbed,
  characterPageCustomId,
  clampPage,
  parseCharacterPageCustomId,
  wrapPage,
  autocompleteCharacters,
  characterInfoFooter,
} = await import('../src/services/character-display.js');
const { formatNumber } = await import('../src/lib/activity-format.js');
const { getDb, closeDb } = await import('../src/lib/db.js');
const { addProfilePoints } = await import('../src/services/profile-store.js');
const {
  setActivePriceModel,
  setPriceModelPercent,
  priceModelState,
} = await import('../src/services/price-models.js');
const { handlePanelApi } = await import('../src/activity/panel.js');

function seedCoins(userId, coins) {
  addProfilePoints(guildId, userId, { coins }, { coinType: 'admin', coinDetail: { source: 'test' } });
}

function coinsOf(userId) {
  return (
    Number(
      getDb()
        .prepare('SELECT coins FROM profiles WHERE guild_id = ? AND user_id = ?')
        .get(guildId, userId)?.coins ?? 0,
    ) || 0
  );
}

after(() => {
  closeDb();
  rmSync(dataDir, { recursive: true, force: true });
});

test('character pagination customId parses, clamps, wraps and validates bounds', () => {
  const id = characterPageCustomId({
    mode: 'all',
    ownerId: '111111111111111111',
    targetId: '111111111111111111',
    page: 3,
    action: 'next',
  });

  assert.ok(id.length < 100);
  assert.deepEqual(parseCharacterPageCustomId(id), {
    mode: 'all',
    ownerId: '111111111111111111',
    targetId: '111111111111111111',
    page: 3,
    action: 'next',
  });

  assert.equal(parseCharacterPageCustomId('charpg:bad:1:1:1:next'), null);
  assert.equal(parseCharacterPageCustomId('charpg:all:1:1:0:next'), null);
  assert.equal(parseCharacterPageCustomId('charpg:all:1:1:1:evil'), null);
  assert.equal(parseCharacterPageCustomId('other:all:1:1:1:next'), null);

  assert.equal(clampPage(0, 5), 1);
  assert.equal(clampPage(9, 5), 5);
  assert.equal(clampPage(3, 5), 3);
  assert.equal(wrapPage(0, 5), 5);
  assert.equal(wrapPage(6, 5), 1);
  assert.equal(wrapPage(2, 1), 1);
});

test('price model scales character display, purchase deduction and embeds consistently', () => {
  const adjusted = setPriceModelPercent(guildId, 3, 150);
  assert.equal(adjusted.ok, true);
  assert.equal(setActivePriceModel(guildId, 3).ok, true);
  assert.equal(priceModelState(guildId).percent, 150);

  const alpha = characterById('alpha');
  const effective = characterPrice(guildId, alpha);
  assert.equal(effective, 750);

  const { embed } = buildCharacterEmbed({
    guildId,
    character: alpha,
    owned: false,
    footer: '1 / 3',
  });
  assert.equal(embed.data.author.name, 'Alpha');
  assert.equal(embed.data.description, `One Piece\n**${formatNumber(750)}** 🪙`);

  const ownedEmbed = buildCharacterEmbed({
    guildId,
    character: alpha,
    owned: true,
    footer: '1 / 3 • مملوكة',
  });
  assert.notEqual(ownedEmbed.embed.data.color, embed.data.color);

  seedCoins('buyer-1', 2000);
  const bought = purchaseCharacter({
    guildId,
    userId: 'buyer-1',
    characterId: 'alpha',
  });

  assert.equal(bought.ok, true);
  assert.equal(bought.price, 750);
  assert.equal(bought.balance, 1250);
  assert.equal(coinsOf('buyer-1'), 1250);
  assert.equal(ownedCharacterIds(guildId, 'buyer-1').has('alpha'), true);
});

test('duplicate purchase is refused while multiple members can own one character', () => {
  seedCoins('multi-1', 5000);
  seedCoins('multi-2', 5000);

  const first = purchaseCharacter({ guildId, userId: 'multi-1', characterId: 'beta' });
  assert.equal(first.ok, true);
  assert.equal(first.price, 450);

  const duplicate = purchaseCharacter({ guildId, userId: 'multi-1', characterId: 'beta' });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.reason, 'owned');

  const second = purchaseCharacter({ guildId, userId: 'multi-2', characterId: 'beta' });
  assert.equal(second.ok, true);
  assert.equal(second.price, 450);
  assert.equal(characterOwnerCount(guildId, 'beta'), 2);

  const broke = purchaseCharacter({ guildId, userId: 'multi-3', characterId: 'beta' });
  assert.equal(broke.ok, false);
  assert.equal(broke.reason, 'funds');
});

test('admin grant, revoke with refund, and edit behave correctly', async () => {
  seedCoins('grant-user', 0);
  const granted = grantCharacter({
    guildId,
    userId: 'grant-user',
    characterId: 'alpha',
    actorId: 'admin-1',
  });
  assert.equal(granted.ok, true);
  assert.equal(granted.paidPrice, 0);
  assert.equal(grantCharacter({
    guildId,
    userId: 'grant-user',
    characterId: 'alpha',
    actorId: 'admin-1',
  }).reason, 'owned');

  const revokedGrant = revokeCharacter({
    guildId,
    userId: 'grant-user',
    characterId: 'alpha',
    refund: true,
    actorId: 'admin-1',
  });
  assert.equal(revokedGrant.ok, true);
  assert.equal(revokedGrant.refund, 0);
  assert.equal(ownedCharacterIds(guildId, 'grant-user').has('alpha'), false);

  // Revoking a paid purchase refunds the recorded paid price, not the current
  // effective price.
  const before = coinsOf('buyer-1');
  const revokedPaid = revokeCharacter({
    guildId,
    userId: 'buyer-1',
    characterId: 'alpha',
    refund: true,
    actorId: 'admin-1',
  });
  assert.equal(revokedPaid.ok, true);
  assert.equal(revokedPaid.refund, 750);
  assert.equal(coinsOf('buyer-1'), before + 750);

  await updateCharacter('alpha', { series: 'Naruto', price: 600 });
  assert.equal(characterById('alpha').series, 'Naruto');
  assert.equal(characterById('alpha').price, 600);
  assert.equal(characterPrice(guildId, characterById('alpha')), 900);

  await updateCharacter('alpha', { series: '' });
  assert.equal(characterById('alpha').series, null);
  assert.equal(characterById('alpha').name, 'Alpha');
  assert.equal(characterById('alpha').price, 600);

  // Admin autocomplete includes archived characters, while public search hides them.
  assert.equal(autocompleteCharacters('Naruto', { includeArchived: true }).length, 0);
  assert.equal(autocompleteCharacters('old hero', { includeArchived: true })[0].id, 'archived-one');
  assert.equal(autocompleteCharacters('old hero').length, 0);
  assert.equal(autocompleteCharacters('Naruto').length, 0);

  await archiveCharacter('alpha');
  assert.equal(characterById('alpha').archived, true);
  assert.equal(autocompleteCharacters('Alpha').length, 0);
  assert.equal(autocompleteCharacters('Alpha', { includeArchived: true })[0].id, 'alpha');
  await restoreCharacter('alpha');
  assert.equal(characterById('alpha').archived, false);

  assert.match(characterInfoFooter(guildId, 'multi-1', characterById('beta')), /يملكها/);
});

function makeFakeClient() {
  const guild = {
    id: guildId,
    name: 'Test Guild',
    channels: { cache: new Map() },
    roles: { cache: new Map() },
    members: { cache: new Map() },
  };

  return {
    guilds: {
      cache: new Map([[guildId, guild]]),
    },
  };
}

function panelRequest({ method = 'GET', route, body = null, cookie = '', csrf = true }) {
  const payload = body === null ? [] : [Buffer.from(JSON.stringify(body))];
  const req = Readable.from(payload);
  req.method = method;
  req.url = route;
  req.headers = {
    cookie,
    ...(csrf ? { 'x-panel-request': '1' } : {}),
    ...(body === null ? {} : { 'content-type': 'application/json' }),
    host: 'localhost',
  };
  req.socket = { remoteAddress: '127.0.0.1' };

  return new Promise((resolve) => {
    const res = {
      headersSent: false,
      status: 0,
      headers: {},
      writeHead(status, headers) {
        this.status = status;
        this.headers = headers ?? {};
        this.headersSent = true;
      },
      end(chunk = '') {
        let json = null;
        try {
          json = chunk ? JSON.parse(String(chunk)) : null;
        } catch {
          json = null;
        }
        resolve({ status: this.status, headers: this.headers, json });
      },
      destroy() {},
    };

    handlePanelApi(req, res, makeFakeClient(), route, new URL(route, 'http://localhost')).catch(
      (error) => resolve({ status: 500, headers: {}, json: { ok: false, error: String(error) } }),
    );
  });
}

test('panel inventory endpoints enforce auth/CSRF and manage characters and backgrounds', async () => {
  const client = makeFakeClient();
  const unauth = await panelRequest({ route: '/api/panel/characters' });
  assert.equal(unauth.status, 401);

  const login = await panelRequest({
    method: 'POST',
    route: '/api/panel/login',
    body: { password: 'test-panel-password' },
    csrf: false,
  });
  assert.equal(login.status, 200);
  const cookieHeader =
    login.headers['Set-Cookie'] ?? login.headers['set-cookie'] ?? login.headers['set-cookie'];
  assert.ok(cookieHeader);
  const cookie = String(cookieHeader).split(';')[0];

  // CSRF header is required for mutations.
  const noCsrf = await panelRequest({
    method: 'POST',
    route: '/api/panel/characters',
    body: { action: 'archive', id: 'beta' },
    cookie,
    csrf: false,
  });
  assert.equal(noCsrf.status, 403);

  const list = await panelRequest({ route: '/api/panel/characters', cookie });
  assert.equal(list.status, 200);
  const beta = list.json.characters.find((character) => character.id === 'beta');
  assert.equal(beta.basePrice, 300);
  assert.equal(beta.effectivePrice, 450);

  const updated = await panelRequest({
    method: 'POST',
    route: '/api/panel/characters',
    cookie,
    body: { action: 'update', id: 'beta', series: 'Bleach', price: 200 },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.character.series, 'Bleach');
  assert.equal(updated.json.character.basePrice, 200);
  assert.equal(updated.json.character.effectivePrice, 300);

  const archived = await panelRequest({
    method: 'POST',
    route: '/api/panel/characters',
    cookie,
    body: { action: 'archive', id: 'beta' },
  });
  assert.equal(archived.status, 200);
  assert.equal(archived.json.character.archived, true);

  const restored = await panelRequest({
    method: 'POST',
    route: '/api/panel/characters',
    cookie,
    body: { action: 'restore', id: 'beta' },
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.json.character.archived, false);

  const canvas = createCanvas(225, 350);
  const context = canvas.getContext('2d');
  context.fillStyle = '#e9b95c';
  context.fillRect(0, 0, 225, 350);
  const dataUrl = `data:image/png;base64,${canvas.toBuffer('image/png').toString('base64')}`;

  const created = await panelRequest({
    method: 'POST',
    route: '/api/panel/characters',
    cookie,
    body: { action: 'create', name: 'Gamma', series: 'Bleach', price: 100, image: dataUrl },
  });
  assert.equal(created.status, 200);
  assert.equal(created.json.character.name, 'Gamma');
  assert.equal(created.json.character.series, 'Bleach');

  // Reject a malformed image payload.
  const badImage = await panelRequest({
    method: 'POST',
    route: '/api/panel/characters',
    cookie,
    body: { action: 'create', name: 'Bad', price: 100, image: 'data:image/png;base64,AAAA' },
  });
  assert.equal(badImage.status, 400);

  const deleted = await panelRequest({
    method: 'POST',
    route: '/api/panel/characters',
    cookie,
    body: { action: 'delete', id: created.json.character.id },
  });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.json.characters.some((character) => character.id === created.json.character.id), false);

  const backgrounds = await panelRequest({ route: '/api/panel/backgrounds', cookie });
  assert.equal(backgrounds.status, 200);
  assert.ok(Array.isArray(backgrounds.json.backgrounds));

  const bgCanvas = createCanvas(400, 200);
  const bgContext = bgCanvas.getContext('2d');
  bgContext.fillStyle = '#101828';
  bgContext.fillRect(0, 0, 400, 200);
  const bgImage = `data:image/png;base64,${bgCanvas.toBuffer('image/png').toString('base64')}`;

  const createdBg = await panelRequest({
    method: 'POST',
    route: '/api/panel/backgrounds',
    cookie,
    body: { action: 'create', name: 'Test Wallpaper', price: 100, level: 2, image: bgImage },
  });
  assert.equal(createdBg.status, 200);
  assert.equal(createdBg.json.background.name, 'Test Wallpaper');

  const deletedBg = await panelRequest({
    method: 'POST',
    route: '/api/panel/backgrounds',
    cookie,
    body: { action: 'delete', id: createdBg.json.background.id },
  });
  assert.equal(deletedBg.status, 200);

  const store = await panelRequest({ route: '/api/panel/store', cookie });
  assert.equal(store.status, 200);
  assert.ok(Array.isArray(store.json.items));
  assert.ok(Array.isArray(store.json.characters));
  assert.ok(Array.isArray(store.json.backgrounds));

  void client;
});

test('character rarity can be overridden independently of price', async () => {
  const updated = await updateCharacter('alpha', { rarity: 'common' });
  assert.equal(updated.rarity, 'common');
  assert.equal(characterRarity(updated), 'common');
  assert.equal(characterById('alpha').rarity, 'common');

  // A price edit keeps the explicit classification.
  const repriced = await updateCharacter('alpha', { price: 500 });
  assert.equal(repriced.rarity, 'common');

  // Archive/restore keep it too.
  await archiveCharacter('alpha');
  const restored = await restoreCharacter('alpha');
  assert.equal(restored.rarity, 'common');

  // Automatic clears the override and follows the price again.
  const auto = await updateCharacter('alpha', { rarity: null });
  assert.equal(auto.rarity, null);
  assert.equal(characterRarity(auto), 'legendary');

  // Arabic labels are accepted; unknown values are rejected.
  const arabic = await updateCharacter('alpha', { rarity: 'ملحمي' });
  assert.equal(arabic.rarity, 'epic');
  await assert.rejects(() => updateCharacter('alpha', { rarity: 'mythic' }), /التصنيف/);

  // Reset so later tests see the original derived rarity.
  await updateCharacter('alpha', { rarity: null });
});
