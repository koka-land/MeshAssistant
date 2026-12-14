const test = require('node:test');
const assert = require('node:assert/strict');
const { ProfileStore } = require('./profile-store.cjs');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

const school = {
    account: 'demo-owner', profile: 'demo-teacher', device: 'demo-school',
    mode: 'regular', pro: true
};
const home = { ...school, device: 'demo-home' };

function setup(t) {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-pro-'));
    const path = join(dir, 'test.sqlite');
    const stores = [];
    t.after(() => {
        for (const store of stores) store.close();
        rmSync(dir, { recursive: true });
    });
    function open() {
        const store = new ProfileStore(path);
        stores.push(store);
        return store;
    }
    const db = open();
    return { db, open, id: db.link(school, true) };
}

test('home needs confirmation and sees saved favorites after reopening', t => {
    const { db, open, id } = setup(t);
    db.save(school, id, 0, ['skills', 'no-homework']);
    const second = open();
    assert.throws(() => second.link(home, false), /CONFIRMATION_REQUIRED/);
    assert.throws(() => second.read(home, id), /LINK_REQUIRED/);
    const homeId = second.link(home, true);
    assert.equal(second.link(home, true), homeId);
    assert.deepEqual(open().read(home, homeId), {
        favorites: ['skills', 'no-homework'], revision: 1
    });
});

test('same profile in another account and another journal are isolated', t => {
    const { db, id } = setup(t);
    for (const changed of [{ account: 'demo-other' }, { profile: 'demo-other' }]) {
        const user = { ...school, ...changed };
        const other = db.link(user, true);
        assert.throws(() => db.read(user, id), /LINK_REQUIRED/);
        assert.throws(() => db.save(user, id, 0, ['skills']), /STALE_OR_UNLINKED/);
        assert.deepEqual(db.read(user, other).favorites, []);
    }
});

test('private, unknown, missing, expired and non-demo contexts fail closed', t => {
    const { db, id } = setup(t);
    for (const change of [{ mode: 'incognito' }, { mode: null }, { pro: false },
        { profile: '' }, { account: null }, { profile: '123' }, { device: undefined }]) {
        const user = { ...school, ...change };
        assert.throws(() => db.link(user, true), /SESSION_UNAVAILABLE/);
        assert.throws(() => db.read(user, id), /SESSION_UNAVAILABLE/);
        assert.throws(() => db.save(user, id, 0, []), /SESSION_UNAVAILABLE/);
    }
});

test('stale device cannot overwrite a more recent change', t => {
    const { db, open, id } = setup(t);
    const second = open();
    const homeId = second.link(home, true);
    const before = second.read(home, homeId);
    db.save(school, id, 0, ['metrics']);
    assert.throws(() => second.save(home, homeId, before.revision, []), /STALE_OR_UNLINKED/);
    const latest = second.read(home, homeId);
    assert.deepEqual(latest.favorites, ['metrics']);
    second.save(home, homeId, latest.revision, ['lessons']);
    assert.deepEqual(db.read(school, id).favorites, ['lessons']);
});

test('unlink survives expiration and invalidates outstanding requests even after relink', t => {
    const { db, id } = setup(t);
    const homeId = db.link(home, true);
    assert.equal(db.unlink({ ...school, pro: false }, id), true);
    const replacement = db.link(school, true);
    assert.notEqual(id, replacement);
    assert.throws(() => db.save(school, id, 0, ['skills']), /STALE_OR_UNLINKED/);
    assert.equal(db.read(home, homeId).revision, 0);
});

test('reject arbitrary payloads, duplicate entries and invalid revisions', t => {
    const { db, id } = setup(t);
    for (const value of [null, {}, ['unknown'], ['skills', 'skills'], Array(1)]) {
        assert.throws(() => db.save(school, id, 0, value), /INVALID_PREFERENCES/);
    }
    assert.throws(() => db.save(school, id, -1, []), /INVALID_PREFERENCES/);
    assert.equal(db.read(school, id).revision, 0);
});
