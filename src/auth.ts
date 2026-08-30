import { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';

// ─── Configuration ──────────────────────────────────────────────────────────

const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(64).toString('hex');
const JWT_EXPIRY = '7d'; // Tokens expire after 7 days
const BCRYPT_SALT_ROUNDS = 12;

if (!process.env.JWT_SECRET) {
  console.warn(
    '⚠️  JWT_SECRET not set in .env — using a random secret. Tokens will invalidate on restart.'
  );
}

// ─── Types ───────────────────────────────────────────────────────────────────

export interface AuthPayload {
  userId: string;
  email: string;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthPayload;
}

// ─── Token Utilities ─────────────────────────────────────────────────────────

function generateToken(payload: AuthPayload): string {
  return jwt.sign(payload, JWT_SECRET, {
    expiresIn: JWT_EXPIRY,
    algorithm: 'HS256',
  });
}

function verifyToken(token: string): AuthPayload {
  return jwt.verify(token, JWT_SECRET, {
    algorithms: ['HS256'],
  }) as AuthPayload;
}

// ─── Auth Middleware ─────────────────────────────────────────────────────────

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization;

  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const token = header.slice(7);

  try {
    const payload = verifyToken(token);
    req.user = payload;
    next();
  } catch (err: any) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token expired', code: 'TOKEN_EXPIRED' });
    }
    return res.status(401).json({ error: 'Invalid token', code: 'INVALID_TOKEN' });
  }
}

// ─── Input Validation ────────────────────────────────────────────────────────

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

function validatePassword(password: string): { valid: boolean; reason?: string } {
  if (password.length < 8) {
    return { valid: false, reason: 'Password must be at least 8 characters' };
  }
  if (password.length > 128) {
    return { valid: false, reason: 'Password must be at most 128 characters' };
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, reason: 'Password must contain at least one uppercase letter' };
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, reason: 'Password must contain at least one lowercase letter' };
  }
  if (!/[0-9]/.test(password)) {
    return { valid: false, reason: 'Password must contain at least one number' };
  }
  return { valid: true };
}

function validateUsername(username: string): { valid: boolean; reason?: string } {
  const trimmed = username.trim().toLowerCase();
  if (trimmed.length < 3) {
    return { valid: false, reason: 'Username must be at least 3 characters' };
  }
  if (trimmed.length > 24) {
    return { valid: false, reason: 'Username must be at most 24 characters' };
  }
  if (!/^[a-z0-9_]+$/.test(trimmed)) {
    return { valid: false, reason: 'Username can only contain letters, numbers, and underscores' };
  }
  return { valid: true };
}

// ─── Database Schema Bootstrap ───────────────────────────────────────────────

export async function initAuthTables(sql: any): Promise<void> {
  if (!sql) return;

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        display_name TEXT,
        username TEXT UNIQUE,
        has_completed_onboarding BOOLEAN DEFAULT FALSE,
        profile_data JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;

    // Alter table safely for existing databases
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT UNIQUE`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS has_completed_onboarding BOOLEAN DEFAULT FALSE`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_data JSONB DEFAULT '{}'::jsonb`;

    await sql`
      CREATE INDEX IF NOT EXISTS idx_users_email ON users (email)
    `;
    await sql`
      CREATE INDEX IF NOT EXISTS idx_users_username ON users (LOWER(username))
    `;
    console.log('  ✅ Neon database users table & schema migration checks passed.');
  } catch (e: any) {
    console.error('  ⚠️ Failed to create/migrate auth tables:', e.message);
  }
}

// ─── Route Handlers ──────────────────────────────────────────────────────────

export function createAuthRoutes(sql: any) {
  // ────────── POST /api/auth/signup ──────────
  async function signup(req: Request, res: Response) {
    try {
      const { email, password } = req.body;

      if (!email || !password) {
        return res.status(400).json({ error: 'Email and password are required' });
      }

      const trimmedEmail = email.trim().toLowerCase();

      if (!isValidEmail(trimmedEmail)) {
        return res.status(400).json({ error: 'Invalid email address' });
      }

      const pwCheck = validatePassword(password);
      if (!pwCheck.valid) {
        return res.status(400).json({ error: pwCheck.reason });
      }

      if (!sql) {
        return res.status(503).json({ error: 'Database not available' });
      }

      const existingUsers = await sql`
        SELECT id FROM users WHERE email = ${trimmedEmail}
      `;

      if (existingUsers.length > 0) {
        return res.status(409).json({ error: 'An account with this email already exists' });
      }

      const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);

      const result = await sql`
        INSERT INTO users (email, password_hash, has_completed_onboarding)
        VALUES (${trimmedEmail}, ${passwordHash}, FALSE)
        RETURNING id, email, display_name, username, has_completed_onboarding, profile_data, created_at
      `;

      const user = result[0];

      const token = generateToken({
        userId: user.id,
        email: user.email,
      });

      console.log(`  ✅ New user registered: ${trimmedEmail}`);

      return res.status(201).json({
        token,
        user: {
          id: user.id,
          email: user.email,
          displayName: user.display_name,
          username: user.username,
          hasCompletedOnboarding: user.has_completed_onboarding ?? false,
          profileData: user.profile_data || {},
          createdAt: user.created_at,
        },
      });
    } catch (err: any) {
      console.error('Signup error:', err.message);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }

  // ────────── POST /api/auth/login ──────────
  async function login(req: Request, res: Response) {
    try {
      const { email, password } = req.body;

      if (!email || !password) {
        return res.status(400).json({ error: 'Email and password are required' });
      }

      const trimmedEmail = email.trim().toLowerCase();

      if (!sql) {
        return res.status(503).json({ error: 'Database not available' });
      }

      const users = await sql`
        SELECT id, email, password_hash, display_name, username, has_completed_onboarding, profile_data, created_at FROM users
        WHERE email = ${trimmedEmail}
      `;

      if (users.length === 0) {
        return res.status(401).json({ error: 'Invalid email or password' });
      }

      const user = users[0];

      const isMatch = await bcrypt.compare(password, user.password_hash);

      if (!isMatch) {
        return res.status(401).json({ error: 'Invalid email or password' });
      }

      const token = generateToken({
        userId: user.id,
        email: user.email,
      });

      await sql`
        UPDATE users SET updated_at = NOW() WHERE id = ${user.id}
      `;

      console.log(`  🔓 User logged in: ${trimmedEmail}`);

      return res.json({
        token,
        user: {
          id: user.id,
          email: user.email,
          displayName: user.display_name,
          username: user.username,
          hasCompletedOnboarding: user.has_completed_onboarding ?? false,
          profileData: user.profile_data || {},
          createdAt: user.created_at,
        },
      });
    } catch (err: any) {
      console.error('Login error:', err.message);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }

  // ────────── GET /api/auth/me ──────────
  async function getMe(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user || !sql) {
        return res.status(401).json({ error: 'Not authenticated' });
      }

      const users = await sql`
        SELECT id, email, display_name, username, has_completed_onboarding, profile_data, created_at FROM users
        WHERE id = ${req.user.userId}
      `;

      if (users.length === 0) {
        return res.status(404).json({ error: 'User not found' });
      }

      const user = users[0];

      return res.json({
        user: {
          id: user.id,
          email: user.email,
          displayName: user.display_name,
          username: user.username,
          hasCompletedOnboarding: user.has_completed_onboarding ?? false,
          profileData: user.profile_data || {},
          createdAt: user.created_at,
        },
      });
    } catch (err: any) {
      console.error('GetMe error:', err.message);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }

  // ────────── GET /api/auth/check-username ──────────
  async function checkUsername(req: Request, res: Response) {
    try {
      const username = (req.query.username as string || '').trim().toLowerCase();
      const currentUserId = req.query.currentUserId as string;

      if (!username) {
        return res.status(400).json({ available: false, reason: 'Username is required' });
      }

      const validation = validateUsername(username);
      if (!validation.valid) {
        return res.status(400).json({ available: false, reason: validation.reason });
      }

      if (!sql) {
        return res.status(530).json({ available: true });
      }

      let query;
      if (currentUserId) {
        query = await sql`
          SELECT id FROM users WHERE LOWER(username) = ${username} AND id != ${currentUserId}
        `;
      } else {
        query = await sql`
          SELECT id FROM users WHERE LOWER(username) = ${username}
        `;
      }

      if (query.length > 0) {
        return res.json({ available: false, reason: 'Username is already taken by another user' });
      }

      return res.json({ available: true });
    } catch (err: any) {
      console.error('CheckUsername error:', err.message);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }

  // ────────── PUT /api/auth/profile (Protected) ──────────
  async function updateProfile(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user || !sql) {
        return res.status(401).json({ error: 'Not authenticated' });
      }

      const { username, displayName, hasCompletedOnboarding, profileData } = req.body;

      // 1. If username provided, check for uniqueness
      if (username) {
        const trimmedUsername = username.trim().toLowerCase();
        const v = validateUsername(trimmedUsername);
        if (!v.valid) {
          return res.status(400).json({ error: v.reason });
        }

        const existing = await sql`
          SELECT id FROM users WHERE LOWER(username) = ${trimmedUsername} AND id != ${req.user.userId}
        `;
        if (existing.length > 0) {
          return res.status(409).json({ error: 'Username is already taken' });
        }
      }

      // 2. Fetch current user data
      const currentUsers = await sql`
        SELECT display_name, username, has_completed_onboarding, profile_data FROM users
        WHERE id = ${req.user.userId}
      `;

      if (currentUsers.length === 0) {
        return res.status(404).json({ error: 'User not found' });
      }

      const current = currentUsers[0];

      const newDisplayName = displayName !== undefined ? displayName : current.display_name;
      const newUsername = username !== undefined ? username.trim().toLowerCase() : current.username;
      const newHasCompleted = hasCompletedOnboarding !== undefined ? Boolean(hasCompletedOnboarding) : (current.has_completed_onboarding ?? false);
      const mergedProfileData = profileData !== undefined ? { ...current.profile_data, ...profileData } : current.profile_data;

      const result = await sql`
        UPDATE users
        SET display_name = ${newDisplayName},
            username = ${newUsername},
            has_completed_onboarding = ${newHasCompleted},
            profile_data = ${JSON.stringify(mergedProfileData)}::jsonb,
            updated_at = NOW()
        WHERE id = ${req.user.userId}
        RETURNING id, email, display_name, username, has_completed_onboarding, profile_data, created_at
      `;

      const updatedUser = result[0];

      return res.json({
        user: {
          id: updatedUser.id,
          email: updatedUser.email,
          displayName: updatedUser.display_name,
          username: updatedUser.username,
          hasCompletedOnboarding: updatedUser.has_completed_onboarding ?? false,
          profileData: updatedUser.profile_data || {},
          createdAt: updatedUser.created_at,
        },
      });
    } catch (err: any) {
      console.error('UpdateProfile error:', err.message);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }

  return { signup, login, getMe, checkUsername, updateProfile };
}
