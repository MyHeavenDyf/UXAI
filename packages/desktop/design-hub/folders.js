// Ownership is assigned from verified credentials only, never request fields.
function canDelete(d, user, path) {
  return (
    user.role === "admin" ||
    (user.role === "editor" &&
      !!user.id &&
      d.folderOwners?.[path] === (user.parent || user.id))
  );
}
function trackFolders(d, next, user) {
  const owners = new Map(Object.entries(d.folderOwners || {}));
  for (const path of next.folders)
    if (!d.folders.includes(path)) owners.set(path, user.parent || user.id);
  for (const path of d.folders)
    if (!next.folders.includes(path)) owners.delete(path);
  next.folderOwners = Object.fromEntries(owners);
}
function removeFolder(d, path, revision) {
  if (
    revision !== d.revision ||
    !d.folders.includes(path) ||
    d.folders.some((f) => f.startsWith(path + "/")) ||
    d.items.some((x) => x.folder === path || x.folder?.startsWith(path + "/"))
  )
    return false;
  d.folders.splice(d.folders.indexOf(path), 1);
  return true;
}
module.exports = { canDelete, trackFolders, removeFolder };
