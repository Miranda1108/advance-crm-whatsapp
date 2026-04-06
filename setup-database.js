const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
require('dotenv').config();

// Usar DATABASE_URL para Railway
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});
async function setupDatabase() {
  const client = await pool.connect();

  try {
    console.log('🔧 Configurando base de datos...\n');

    // Crear tabla de asesores (con columna role)
    await client.query(`
      CREATE TABLE IF NOT EXISTS advisors (
        id SERIAL PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        email VARCHAR(100) UNIQUE NOT NULL,
        phone VARCHAR(20) UNIQUE NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        role VARCHAR(20) DEFAULT 'advisor',
        is_active BOOLEAN DEFAULT true,
        max_daily_appointments INTEGER DEFAULT 10,
        working_hours JSONB DEFAULT '{"start": 9, "end": 17, "days": [1,2,3,4,5]}'::jsonb,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    // Agregar columna role si no existe (para DBs existentes)
    await client.query(`
      ALTER TABLE advisors ADD COLUMN IF NOT EXISTS role VARCHAR(20) DEFAULT 'advisor';
    `);
    console.log('✅ Tabla advisors creada/actualizada');

    // Crear tabla de conversaciones
    await client.query(`
      CREATE TABLE IF NOT EXISTS conversations (
        id SERIAL PRIMARY KEY,
        phone VARCHAR(20) NOT NULL,
        advisor_id INTEGER REFERENCES advisors(id),
        stage VARCHAR(50) NOT NULL,
        status VARCHAR(20) DEFAULT 'active',
        data JSONB DEFAULT '{}'::jsonb,
        history JSONB DEFAULT '[]'::jsonb,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        completed_at TIMESTAMP
      );
    `);
    console.log('✅ Tabla conversations creada');

    // Crear tabla de citas
    await client.query(`
      CREATE TABLE IF NOT EXISTS appointments (
        id SERIAL PRIMARY KEY,
        appointment_id VARCHAR(50) UNIQUE NOT NULL,
        conversation_id INTEGER REFERENCES conversations(id),
        advisor_id INTEGER REFERENCES advisors(id),
        phone VARCHAR(20) NOT NULL,
        client_name VARCHAR(100),
        start_time TIMESTAMP NOT NULL,
        end_time TIMESTAMP NOT NULL,
        status VARCHAR(20) DEFAULT 'scheduled',
        data JSONB DEFAULT '{}'::jsonb,
        reminder_24h_sent BOOLEAN DEFAULT false,
        reminder_1h_sent BOOLEAN DEFAULT false,
        google_calendar_event_id VARCHAR(255),
        outlook_calendar_event_id VARCHAR(255),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    console.log('✅ Tabla appointments creada');

    // Crear tabla de mensajes
    await client.query(`
      CREATE TABLE IF NOT EXISTS messages (
        id SERIAL PRIMARY KEY,
        conversation_id INTEGER REFERENCES conversations(id),
        phone VARCHAR(20) NOT NULL,
        role VARCHAR(20) NOT NULL,
        message TEXT NOT NULL,
        message_type VARCHAR(20) DEFAULT 'text',
        metadata JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    console.log('✅ Tabla messages creada');

    // Crear tabla de métricas diarias
    await client.query(`
      CREATE TABLE IF NOT EXISTS daily_metrics (
        id SERIAL PRIMARY KEY,
        date DATE UNIQUE NOT NULL,
        total_conversations INTEGER DEFAULT 0,
        completed_conversations INTEGER DEFAULT 0,
        total_appointments INTEGER DEFAULT 0,
        conversion_rate DECIMAL(5,2),
        capital_ranges JSONB DEFAULT '{}'::jsonb,
        peak_hours JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    console.log('✅ Tabla daily_metrics creada');

    // Crear tabla de backups
    await client.query(`
      CREATE TABLE IF NOT EXISTS backups (
        id SERIAL PRIMARY KEY,
        filename VARCHAR(255) NOT NULL,
        file_path VARCHAR(500) NOT NULL,
        file_size BIGINT,
        backup_type VARCHAR(50) DEFAULT 'automatic',
        status VARCHAR(20) DEFAULT 'completed',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    console.log('✅ Tabla backups creada');

    // ============================================
    // NUEVA: Tabla días suspendidos
    // ============================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS suspended_days (
        id SERIAL PRIMARY KEY,
        advisor_id INTEGER REFERENCES advisors(id) NOT NULL,
        date DATE NOT NULL,
        reason VARCHAR(255),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(advisor_id, date)
      );
    `);
    console.log('✅ Tabla suspended_days creada');

    // Crear índices para mejorar rendimiento
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_conversations_phone ON conversations(phone);
      CREATE INDEX IF NOT EXISTS idx_conversations_status ON conversations(status);
      CREATE INDEX IF NOT EXISTS idx_appointments_start_time ON appointments(start_time);
      CREATE INDEX IF NOT EXISTS idx_appointments_advisor ON appointments(advisor_id);
      CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_daily_metrics_date ON daily_metrics(date);
      CREATE INDEX IF NOT EXISTS idx_suspended_days_advisor ON suspended_days(advisor_id, date);
    `);
    console.log('✅ Índices creados');

    // ============================================
    // MIGRACIÓN: TIMESTAMP → TIMESTAMPTZ
    // ============================================
    await client.query(`
      ALTER TABLE appointments
        ALTER COLUMN start_time TYPE TIMESTAMPTZ USING start_time AT TIME ZONE 'America/Mexico_City',
        ALTER COLUMN end_time TYPE TIMESTAMPTZ USING end_time AT TIME ZONE 'America/Mexico_City';
    `);
    console.log('✅ Migración TIMESTAMPTZ aplicada');

    // Columna followup_sent para seguimiento post-cita
    await client.query(`
      ALTER TABLE appointments ADD COLUMN IF NOT EXISTS followup_sent BOOLEAN DEFAULT false;
    `);
    console.log('✅ Columna followup_sent agregada');

    // ============================================
    // SEED: Admin Principal
    // ============================================
    const adminPassword = process.env.ADMIN_PASSWORD || 'admin123';
    const adminHash = await bcrypt.hash(adminPassword, 10);
    await client.query(`
      INSERT INTO advisors (name, email, phone, password_hash, role, is_active)
      VALUES ('Admin Principal', $1, $2, $3, 'admin', true)
      ON CONFLICT (email) DO UPDATE SET password_hash = $3, role = 'admin';
    `, [
      process.env.ADMIN_EMAIL || 'admin@example.com',
      process.env.ADMIN_PHONE || '52XXXXXXXXXX',
      adminHash
    ]);
    console.log('✅ Admin Principal creado/actualizado');

    // ============================================
    // SEED: Asesor 1
    // ============================================
    const advisor1Password = process.env.ADVISOR1_PASSWORD || process.env.FRANCISCO_PASSWORD || 'advisor123';
    const advisor1Hash = await bcrypt.hash(advisor1Password, 10);
    await client.query(`
      INSERT INTO advisors (name, email, phone, password_hash, role, is_active)
      VALUES ($1, $2, $3, $4, 'advisor', true)
      ON CONFLICT (email) DO UPDATE SET password_hash = $4, role = 'advisor';
    `, [
      process.env.ADVISOR1_NAME || 'Asesor 1',
      process.env.ADVISOR1_EMAIL || 'advisor1@example.com',
      process.env.ADVISOR1_PHONE || '52XXXXXXXXXX',
      advisor1Hash
    ]);
    console.log('✅ Asesor 1 creado/actualizado');

    // ============================================
    // SEED: Asesor 2
    // ============================================
    const advisor2Password = process.env.ADVISOR2_PASSWORD || process.env.PAOLA_PASSWORD || 'advisor123';
    const advisor2Hash = await bcrypt.hash(advisor2Password, 10);
    await client.query(`
      INSERT INTO advisors (name, email, phone, password_hash, role, is_active)
      VALUES ($1, $2, $3, $4, 'advisor', true)
      ON CONFLICT (email) DO UPDATE SET password_hash = $4, role = 'advisor';
    `, [
      process.env.ADVISOR2_NAME || 'Asesor 2',
      process.env.ADVISOR2_EMAIL || 'advisor2@example.com',
      process.env.ADVISOR2_PHONE || '52XXXXXXXXXX',
      advisor2Hash
    ]);
    console.log('✅ Asesor 2 creado/actualizado');

    console.log('\n🎉 ¡Base de datos configurada exitosamente!\n');
    console.log('📊 Tablas creadas:');
    console.log('   - advisors (asesores) — con roles y passwords');
    console.log('   - conversations (conversaciones)');
    console.log('   - appointments (citas)');
    console.log('   - messages (mensajes)');
    console.log('   - daily_metrics (métricas diarias)');
    console.log('   - backups (copias de seguridad)');
    console.log('   - suspended_days (días suspendidos por asesor)');
    console.log('\n👤 Usuarios creados:');
    console.log('   - Admin: ' + (process.env.ADMIN_EMAIL || 'admin@example.com') + ' / ' + adminPassword);
    console.log('   - Asesor 1: ' + (process.env.ADVISOR1_EMAIL || 'advisor1@example.com') + ' / ' + advisor1Password);
    console.log('   - Asesor 2: ' + (process.env.ADVISOR2_EMAIL || 'advisor2@example.com') + ' / ' + advisor2Password);
    console.log('\n⚠️  Cambia las contraseñas en .env antes de producción\n');
    console.log('\n✅ Sistema listo para usar\n');

  } catch (error) {
    console.error('❌ Error configurando base de datos:', error);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

// Ejecutar si se llama directamente
if (require.main === module) {
  setupDatabase().catch(console.error);
}

module.exports = { setupDatabase, pool };
