import fs from 'node:fs';
import path from 'node:path';

export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function replace(file, text) {
  fs.writeFileSync(file + '.tmp', text);
  fs.renameSync(file + '.tmp', file);
}

// Keep one previous valid version. Never rotate damaged input into that slot.
export class SavedFile {
  #previous;
  #blocked = false;

  constructor(file, warn = console.warn) {
    this.file = file;
    this.warn = warn;
    this.name = path.basename(file);
  }

  load(validate) {
    const read = file => {
      const text = fs.readFileSync(file, 'utf8');
      const value = JSON.parse(text);
      if (!isRecord(value)) throw new Error('Invalid saved data');
      const partial = validate(value);
      if (!partial) this.#previous = text;
      return { value, partial };
    };

    let result;
    try {
      result = read(this.file);
      if (!result.partial) return result.value;
    } catch (err) {
      if (err.code === 'ENOENT') return {};
    }

    const copy = this.file + '.unreadable-' + Date.now();
    try {
      fs.copyFileSync(this.file, copy, fs.constants.COPYFILE_EXCL);
      this.warn(`Damaged ${this.name} preserved as ${path.basename(copy)}.`);
    } catch {
      this.#blocked = true;
      this.warn(`Could not back up unreadable ${this.name}. Saving is disabled to protect the original.`);
    }
    // Prefer usable records from the current file over an older snapshot.
    if (result) return result.value;
    try {
      const backup = read(this.file + '.bak');
      this.warn(`Recovered ${this.name} from its backup.`);
      return backup.value;
    } catch {
      this.warn(`No usable backup for ${this.name}. Starting with defaults.`);
      return {};
    }
  }

  save(value) {
    if (this.#blocked) throw new Error(`Saving ${this.name} is disabled to protect the original.`);
    const text = JSON.stringify(value, null, 2) + '\n';
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      if (this.#previous && this.#previous !== text) replace(this.file + '.bak', this.#previous);
      replace(this.file, text);
      this.#previous = text;
    } catch (err) {
      this.warn(`Could not save ${this.name} (${err.code || 'write failed'}). Check your data folder.`);
      throw err;
    }
  }
}
