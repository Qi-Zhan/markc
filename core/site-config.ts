/** Accept a GitHub owner/repo pair or its HTTPS repository URL. */
export function githubRepoSlug(value?: unknown): string | undefined {
  if (typeof value !== "string") return;
  const slug = value.trim().replace(/^https:\/\/github\.com\//i, "").replace(/\/$/, "").replace(/\.git$/, "");
  if (slug && /^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/.test(slug)) return slug;
}
