// Optional one-time import of Google Sheets CSV exports into Neon.
// Export Users, Listings, Enquiries and AuditLog as CSV files into migration/csv/.
// Keep these CSVs private and delete them securely after a verified import.
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { parse } = require('csv-parse/sync');
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL before importing.');
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 10000 });
const dir = path.join(__dirname, 'csv');
function rows(file) {
  const p = path.join(dir, file);
  if (!fs.existsSync(p)) return [];
  return parse(fs.readFileSync(p, 'utf8'), { columns: true, skip_empty_lines: true, bom: true, trim: true });
}
function dateOrNull(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  const d = Number.isFinite(n) && n > 100000000000 ? new Date(n) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}
function bool(v) { return v === true || String(v).toLowerCase() === 'true' || String(v) === '1'; }
async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const u of rows('Users.csv')) {
      if (!u.id || !u.email || !u.salt || !u.passwordHash) continue;
      await client.query(`INSERT INTO users(id,name,email,phone,role,salt,password_hash,created_at,status,email_verified,verify_hash,verify_expires,reset_hash,reset_expires,password_changed_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
        ON CONFLICT (id) DO NOTHING`, [u.id,u.name||'HomeHunt user',String(u.email).toLowerCase(),u.phone||'',u.role||'seeker',u.salt,u.passwordHash,dateOrNull(u.createdAt)||new Date(),u.status||'active',bool(u.emailVerified),u.verifyHash||null,dateOrNull(u.verifyExpires),u.resetHash||null,dateOrNull(u.resetExpires),dateOrNull(u.passwordChangedAt)]);
    }
    for (const l of rows('Listings.csv')) {
      if (!l.id || !l.ownerId || !l.title) continue;
      await client.query(`INSERT INTO listings(id,owner_id,title,listing_type,property_type,county,location,price,bedrooms,bathrooms,image_url,description,contact_phone,status,featured,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT(id) DO NOTHING`, [l.id,l.ownerId,l.title,l.listingType||'rent',l.propertyType||'',l.county||'Kenya',l.location||'',Number(l.price||0),Number(l.bedrooms||0),Number(l.bathrooms||0),l.imageUrl||null,l.description||'',l.contactPhone||'',l.status||'pending',bool(l.featured),dateOrNull(l.createdAt)||new Date()]);
    }
    for (const e of rows('Enquiries.csv')) {
      if (!e.id || !e.propertyId || !e.userId) continue;
      await client.query(`INSERT INTO enquiries(id,property_id,user_id,message,status,created_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING`, [e.id,e.propertyId,e.userId,e.message||'',e.status||'new',dateOrNull(e.createdAt)||new Date()]);
    }
    for (const a of rows('AuditLog.csv')) {
      if (!a.id || !a.event) continue;
      await client.query(`INSERT INTO audit_logs(id,event,actor_id,details,created_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING`, [a.id,a.event,a.actorId||'system',a.details||'',dateOrNull(a.createdAt)||new Date()]);
    }
    await client.query('COMMIT');
    console.log('Import completed. Verify row counts in Neon before switching production traffic.');
  } catch (e) { await client.query('ROLLBACK'); throw e; }
  finally { client.release(); await pool.end(); }
}
main().catch(e => { console.error(e.message); process.exit(1); });
