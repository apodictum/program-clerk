// A harness's own database, read beside the harness that writes it.

// Node 22 has the module without a flag since 22.13, and warns on stderr as it loads, which a refusal's
// message is read from.
const sqliteOf = () => {
  const {emitWarning} = process;
  process.emitWarning = () => {};
  try {
    return process.getBuiltinModule?.('node:sqlite');
  } finally {
    process.emitWarning = emitWarning;
  }
};

export const hasSqlite = () => Boolean(sqliteOf());

/** Null where this Node has no SQLite, or the file can't be read as a database. The caller closes it. */
export const openSqlite = file => {
  try {
    const sqlite = sqliteOf();
    return sqlite ? new sqlite.DatabaseSync(file, {readOnly: true}) : null;
  } catch {
    return null;
  }
};
