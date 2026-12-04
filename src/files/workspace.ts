import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { AppError } from "../errors.ts";

export type FileArea = "memory" | "chat";
const invalid = (message: string) => new AppError(400, "invalid_file", message);
const revision = (text: string) => createHash("sha256").update(text).digest("hex");
function filename(name: string) {
  if (
    !/^[\p{L}\p{N}_-][\p{L}\p{N}_ .-]{0,68}\.(md|txt)$/u.test(name) ||
    /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])([. ]|$)/i.test(name)
  )
    throw invalid("Для заметки нужно простое имя файла .md или .txt.");
  return name;
}

export function workspace(root: string, user: string, chat: string, authorize: () => void) {
  if (![user, chat].every((id) => /^[A-Za-z0-9_-]+$/.test(id))) throw new Error("Invalid storage identity");
  function directory(area: FileArea) {
    authorize();
    if (area !== "chat" && area !== "memory") throw invalid("Неизвестная область файлов.");
    const segments = area === "chat" ? [user, "chats", chat, "files"] : [user, "memory"];
    let path = resolve(root);
    for (const part of ["", ...segments]) {
      path = join(path, part);
      if (!existsSync(path)) mkdirSync(path, { mode: 0o700 });
      const stat = lstatSync(path);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw invalid("Недоступный каталог.");
    }
    return path;
  }
  function entry(area: FileArea, name: string) {
    const path = join(directory(area), filename(name));
    try {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) throw invalid("Недоступный файл.");
      return { path, size: stat.size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { path, size: -1 };
    }
  }
  function read(area: FileArea, name: string) {
    const { path, size } = entry(area, name);
    if (size < 0) throw new AppError(404, "file_not_found", "Личная заметка не найдена.");
    if (size > 65536) throw invalid("Заметка превышает 64 КиБ.");
    const text = readFileSync(path, "utf8");
    return { name, text, version: revision(text) };
  }
  function list(area: FileArea) {
    return readdirSync(directory(area), { withFileTypes: true })
      .filter((f) => f.isFile() && /\.(md|txt)$/.test(f.name))
      .map((f) => f.name)
      .sort();
  }
  function usage() {
    let bytes = 0;
    let count = 0;
    function countNotes(path: string) {
      if (!existsSync(path) || !lstatSync(path).isDirectory()) return;
      for (const file of readdirSync(path, { withFileTypes: true })) {
        if (!file.isFile() || !/\.(md|txt)$/.test(file.name)) continue;
        bytes += lstatSync(join(path, file.name)).size;
        count++;
      }
    }
    const owner = join(root, user);
    countNotes(join(owner, "memory"));
    const chats = join(owner, "chats");
    if (existsSync(chats) && lstatSync(chats).isDirectory()) {
      for (const folder of readdirSync(chats, { withFileTypes: true })) {
        if (folder.isDirectory()) countNotes(join(chats, folder.name, "files"));
      }
    }
    return { bytes, count };
  }
  return {
    list,
    read,
    write(area: FileArea, name: string, text: string, version?: string) {
      const { path, size } = entry(area, name);
      const bytes = Buffer.byteLength(text);
      if (bytes > 65536) throw invalid("Заметка превышает 64 КиБ.");
      if (size < 0 ? version !== undefined : read(area, name).version !== version)
        throw new AppError(409, "file_changed", "Версия заметки изменилась. Перечитайте файл.");
      if (size < 0 && list(area).length >= 64) throw invalid("В этой области уже 64 заметки.");
      const total = usage();
      if (total.bytes - Math.max(size, 0) + bytes > 4 * 1024 * 1024 || total.count + Number(size < 0) > 256) {
        throw invalid("Личная область вмещает до 256 заметок общим объёмом до 4 МиБ.");
      }
      const temporary = join(directory(area), "." + randomUUID());
      try {
        writeFileSync(temporary, text, { flag: "wx", mode: 0o600 });
        renameSync(temporary, path);
      } finally {
        if (existsSync(temporary)) unlinkSync(temporary);
      }
      return { name, version: revision(text) };
    },
    remove(area: FileArea, name: string, version: string) {
      if (read(area, name).version !== version)
        throw new AppError(409, "file_changed", "Версия заметки изменилась. Перечитайте файл.");
      unlinkSync(entry(area, name).path);
      return { name, removed: true };
    },
  };
}
