import readline from 'node:readline';
import { createDbPool, describeDbTarget } from '../db/client.mjs';
import { sanitizeErrorMessage } from '../sync/contracts.mjs';
import { createAuditLogService } from './auditLog.mjs';
import { ADMIN_ROLES, createAdminAuthService } from './sessionService.mjs';

/**
 * Parses CLI flags for server-only admin user provisioning.
 * Deliberately rejects --password=... so plaintext passwords never enter shell history or ps output.
 */
export function parseCreateAdminArgs(argv = []) {
  if (argv.some((arg) => arg.startsWith('--password=') || arg === '--password')) {
    throw new Error(
      'Passing --password on the command line is forbidden. Pipe via stdin or set ADMIN_BOOTSTRAP_PASSWORD in a private subshell.'
    );
  }
  const getFlag = (name) => {
    const match = argv.find((arg) => arg.startsWith(`--${name}=`));
    return match ? match.slice(name.length + 3).trim() : '';
  };

  const email = getFlag('email');
  const displayName = getFlag('name');
  const role = getFlag('role');

  if (!email) throw new Error('Missing required flag: --email=<address>');
  if (!displayName) throw new Error('Missing required flag: --name="<display name>"');
  if (!ADMIN_ROLES.includes(role)) {
    throw new Error(`Invalid or missing --role. Expected one of: ${ADMIN_ROLES.join(', ')}`);
  }

  return { email, displayName, role };
}

function readPasswordFromStdin() {
  return new Promise((resolve, reject) => {
    if (process.stdin.isTTY) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      rl.question('Enter password (input visible in non-masked TTY; prefer piping stdin): ', (answer) => {
        rl.close();
        resolve(answer.replace(/\r?\n$/, ''));
      });
      rl.on('error', reject);
      return;
    }
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1024) {
        reject(new Error('Password input exceeded maximum length.'));
      }
    });
    process.stdin.on('end', () => resolve(data.replace(/\r?\n$/, '')));
    process.stdin.on('error', reject);
  });
}

async function main() {
  const args = parseCreateAdminArgs(process.argv.slice(2));
  const password = process.env.ADMIN_BOOTSTRAP_PASSWORD ?? (await readPasswordFromStdin());
  if (!password) {
    throw new Error('Password is required via stdin or ADMIN_BOOTSTRAP_PASSWORD.');
  }

  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to provision an admin user.');
  }

  const pool = createDbPool({ connectionString });
  try {
    const auditLog = createAuditLogService({ pool });
    const authService = createAdminAuthService({ pool, auditLog });
    const user = await authService.createAdminUser({
      email: args.email,
      displayName: args.displayName,
      password,
      role: args.role,
    });
    console.log(
      JSON.stringify(
        {
          status: 'created',
          target: describeDbTarget(connectionString),
          user,
        },
        null,
        2
      )
    );
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[admin:create-user] ERROR:', sanitizeErrorMessage(err?.message ?? 'Failed to create admin user.'));
    process.exit(1);
  });
}
