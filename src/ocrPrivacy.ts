// Applies only to text explicitly selected for sharing. The source image stays untouched.
export function maskContacts(text: string) {
  return text
    .replace(/[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[邮箱]')
    .replace(/(?<!\d)(?:\+?86[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?!\d)/g, '[手机号]');
}
