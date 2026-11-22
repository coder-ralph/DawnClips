/**
 * Which web addresses DawnClips will turn into clickable links, and which it treats with care. This is the one place to
 * edit: add a domain to a list and every post, comment and reply follows. A domain matches itself and its subdomains
 * (`example.com` also covers `www.example.com`).
 *
 * - blockedLinkDomains: addresses known for phishing, spam or tracking a visitor's IP address. They are shown as plain
 *   text with a "Link disabled" note and are never clickable. The post or comment itself is kept as written.
 * - shortenerDomains: public link shorteners. They are not forbidden (plenty of legitimate links are shortened), but they
 *   hide where they lead, so the link stays clickable and asks for a confirmation before it opens.
 */
export const blockedLinkDomains: readonly string[] = [
  "grabify.link",
  "iplogger.org",
  "iplogger.com",
  "iplogger.ru",
  "ipgrabber.ru",
  "2no.co",
  "yip.su",
  "blasze.com",
  "leancoding.co",
  "stopify.co",
];

export const shortenerDomains: readonly string[] = [
  "bit.ly",
  "tinyurl.com",
  "goo.gl",
  "ow.ly",
  "is.gd",
  "v.gd",
  "buff.ly",
  "cutt.ly",
  "rebrand.ly",
  "rb.gy",
  "shorturl.at",
  "tiny.cc",
  "t.ly",
  "s.id",
  "shorte.st",
  "adf.ly",
];
