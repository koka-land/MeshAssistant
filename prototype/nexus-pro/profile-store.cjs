// Offline model only. The caller represents a trusted session adapter in tests.
// Never pass a browser request directly to this interface.
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');

const assistants = new Set(['skills', 'lessons', 'metrics', 'no-homework']);

function checkSession(session, requirePro = true) {
    if (session?.mode !== 'regular' || (requirePro && session.pro !== true) ||
        ![session.account, session.device, session.profile].every(
            value => typeof value === 'string' && /^demo-[a-z0-9-]{1,48}$/.test(value)
        )) {
        throw new Error('SESSION_UNAVAILABLE');
    }
}

class ProfileStore {
    #db;

    constructor(path) {
        this.#db = new DatabaseSync(path);
        this.#db.exec(`
            PRAGMA foreign_keys = ON;
            PRAGMA busy_timeout = 3000;
            CREATE TABLE IF NOT EXISTS workspaces (
                account TEXT NOT NULL,
                profile TEXT NOT NULL,
                favorites TEXT NOT NULL DEFAULT '[]',
                revision INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (account, profile)
            ) STRICT;
            CREATE TABLE IF NOT EXISTS links (
                account TEXT NOT NULL,
                profile TEXT NOT NULL,
                device TEXT NOT NULL,
                link_id TEXT NOT NULL UNIQUE,
                PRIMARY KEY (account, profile, device),
                FOREIGN KEY (account, profile) REFERENCES workspaces ON DELETE CASCADE
            ) STRICT;
        `);
    }

    close() {
        this.#db.close();
    }

    link(session, confirmed) {
        checkSession(session);
        if (confirmed !== true) throw new Error('CONFIRMATION_REQUIRED');
        const { account, profile, device } = session;
        this.#db.exec('BEGIN IMMEDIATE');
        try {
            this.#db.prepare(`
                INSERT INTO workspaces (account, profile) VALUES (?, ?)
                ON CONFLICT DO NOTHING
            `).run(account, profile);
            this.#db.prepare(`
                INSERT INTO links VALUES (?, ?, ?, ?)
                ON CONFLICT (account, profile, device) DO NOTHING
            `).run(account, profile, device, randomUUID());
            const row = this.#db.prepare(`
                SELECT link_id FROM links WHERE account = ? AND profile = ? AND device = ?
            `).get(account, profile, device);
            this.#db.exec('COMMIT');
            return row.link_id;
        } catch (error) {
            this.#db.exec('ROLLBACK');
            throw error;
        }
    }

    read(session, linkId) {
        checkSession(session);
        const row = this.#db.prepare(`
            SELECT favorites, revision FROM workspaces JOIN links USING (account, profile)
            WHERE account = ? AND profile = ? AND device = ? AND link_id = ?
        `).get(session.account, session.profile, session.device, linkId);
        if (!row) throw new Error('LINK_REQUIRED');
        return { favorites: JSON.parse(row.favorites), revision: row.revision };
    }

    save(session, linkId, revision, favorites) {
        checkSession(session);
        if (!Number.isSafeInteger(revision) || revision < 0 ||
            !Array.isArray(favorites) || favorites.length > assistants.size ||
            new Set(favorites).size !== favorites.length ||
            !Array.from(favorites).every(id => assistants.has(id))) {
            throw new Error('INVALID_PREFERENCES');
        }
        const { account, profile, device } = session;
        const result = this.#db.prepare(`
            UPDATE workspaces SET favorites = ?, revision = revision + 1
            WHERE account = ? AND profile = ? AND revision = ?
              AND EXISTS (
                  SELECT 1 FROM links
                  WHERE account = workspaces.account AND profile = workspaces.profile
                    AND device = ? AND link_id = ?
              )
        `).run(JSON.stringify([...favorites]), account, profile, revision, device, linkId);
        if (result.changes !== 1) throw new Error('STALE_OR_UNLINKED');
        return revision + 1;
    }

    unlink(session, linkId) {
        checkSession(session, false); // Allow disconnect after Pro expires.
        return this.#db.prepare(`
            DELETE FROM links WHERE account = ? AND profile = ? AND device = ? AND link_id = ?
        `).run(session.account, session.profile, session.device, linkId).changes === 1;
    }
}

module.exports = { ProfileStore };
