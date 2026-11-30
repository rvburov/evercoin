// Команды на сервере: администратор, его пароль и код из приложения, список людей.
// docker compose exec api node dist/cli.js <команда> [--login ...] [--name ...]
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadConfig } from "./config.js";
import { TERMINAL, createCtx, type Ctx } from "./context.js";
import { createDb } from "./db/client.js";
import { AppError } from "./lib/errors.js";
import { createAdmin, listUsers, resetTotp, setPasswordFromTerminal } from "./modules/admin/service.js";

const HELP = `Evercoin: команды на сервере

  create-admin --login roman --name "Роман"   создать администратора
  reset-password --login roman                 новый пароль (сессии завершатся)
  reset-2fa --login roman                      сбросить код из приложения: при входе снова QR-код
  users                                        список аккаунтов

Пароль спрашивается дважды и не показывается. Для скриптов: --password-stdin
(пароль одной строкой на входе).`;

export interface Io {
  readPassword: (prompt: string) => Promise<string>;
  readStdin: () => Promise<string>;
  out: (line: string) => void;
  err: (line: string) => void;
}

// Скрытый ввод: символы не печатаются, Backspace стирает, Ctrl+C отменяет
function readHidden(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return Promise.reject(new Error("нет терминала: добавьте -it или --password-stdin"));
  process.stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdin.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write("\n");
    };
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          finish();
          resolve(value);
          return;
        }
        if (char === "\u0003" || char === "\u0004") {
          finish();
          reject(new Error("отменено"));
          return;
        }
        if (char === "\u007f" || char === "\b") value = [...value].slice(0, -1).join("");
        else if (char >= " ") value += char;
      }
    };
    stdin.on("data", onData);
  });
}

async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

export const processIo: Io = {
  readPassword: readHidden,
  readStdin: readAllStdin,
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};

async function newPassword(io: Io, fromStdin: boolean): Promise<string> {
  if (fromStdin) return (await io.readStdin()).split(/\r?\n/)[0] ?? "";
  const first = await io.readPassword("Новый пароль (от 12 знаков, буквы и цифры): ");
  const second = await io.readPassword("Еще раз: ");
  if (first !== second) throw new Error("пароли не совпали");
  return first;
}

function required(value: string | undefined, flag: string): string {
  if (!value) throw new Error(`нужен ${flag}`);
  return value;
}

// Возвращает код выхода: 0 — успех
export async function runCli(ctx: Ctx, argv: string[], io: Io): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      login: { type: "string" },
      name: { type: "string" },
      "password-stdin": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command] = positionals;
  if (!command || values.help) {
    io.out(HELP);
    return command || values.help ? 0 : 1;
  }
  const fromStdin = values["password-stdin"];
  try {
    switch (command) {
      case "create-admin": {
        const login = required(values.login, "--login");
        const name = required(values.name, "--name");
        const user = await createAdmin(ctx, { login, name, password: await newPassword(io, fromStdin) }, TERMINAL);
        io.out(`Администратор ${user.login} создан.`);
        io.out(`Войдите на ${ctx.config.publicOrigin} и отсканируйте QR-код приложением-аутентификатором.`);
        return 0;
      }
      case "reset-password": {
        const login = required(values.login, "--login");
        const user = await setPasswordFromTerminal(ctx, { login, password: await newPassword(io, fromStdin) }, TERMINAL);
        io.out(`Пароль ${user.login} изменен, все его сессии завершены.`);
        return 0;
      }
      case "reset-2fa": {
        const user = await resetTotp(ctx, { login: required(values.login, "--login") }, TERMINAL);
        io.out(`Код из приложения у ${user.login} сброшен. При следующем входе — новый QR-код.`);
        return 0;
      }
      case "users": {
        const rows = await listUsers(ctx);
        if (rows.length === 0) io.out("Аккаунтов нет. Создайте администратора: create-admin");
        for (const user of rows) {
          const flags = [user.role === "admin" ? "администратор" : "участник"];
          if (user.status === "blocked") flags.push("доступ закрыт");
          if (user.role === "admin") flags.push(user.totpEnabledAt ? "код из приложения включен" : "QR-код еще не отсканирован");
          io.out(`${String(user.id).padStart(4)}  ${user.login.padEnd(32)}  ${user.name}  (${flags.join(", ")})`);
        }
        return 0;
      }
      default:
        io.err(`Неизвестная команда: ${command}\n`);
        io.out(HELP);
        return 1;
    }
  } catch (error) {
    if (error instanceof AppError) io.err(`Ошибка: ${error.message}`);
    else if (error instanceof Error) io.err(`Ошибка: ${error.message}`);
    else throw error;
    return 1;
  }
}

// Запуск из терминала, не из тестов
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  // Подсказка работает и без настроек сервера
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    console.log(HELP);
    process.exit(argv.length === 0 ? 1 : 0);
  }
  const config = loadConfig();
  const { db, pool } = createDb(config.databaseUrl);
  const ctx = createCtx(db, config, { warn: (message) => console.error(`Внимание: ${message}`) });
  const code = await runCli(ctx, argv, processIo).finally(() => pool.end());
  process.exitCode = code;
}
