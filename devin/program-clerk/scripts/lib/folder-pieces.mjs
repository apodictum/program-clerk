// Never `_about.md` or a subfolder's. `since` is a day or an ISO time.
export const piecesSince = async (get, folder, since, fields = '') => {
  const dir = folder.slice(0, -'.md'.length) + '/';
  const narrow = fields ? `&fields=${fields}` : '';
  const rows = [];
  for (let offset = 0; ;) {
    const page = await get(
      `/sections?filePrefix=${encodeURIComponent(dir)}&updatedSince=${encodeURIComponent(since)}${narrow}&sort=filePath&order=asc&limit=100&offset=${offset}`
    );
    for (const row of page.items) {
      const name = row.filePath.slice(dir.length);
      if (!name.includes('/') && name !== '_about.md') rows.push(row);
    }
    offset += page.items.length;
    if (!page.items.length || offset >= page.total) return rows;
  }
};
