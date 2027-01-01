import { UserContent } from './protocol';

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_IMAGES = 4;
const MAX_TOTAL_BYTES = 3 * 1024 * 1024;

export function toContent(message: string, attachments: unknown): UserContent {
  if (attachments === undefined || (Array.isArray(attachments) && !attachments.length)) return message;
  if (!Array.isArray(attachments) || attachments.length > MAX_IMAGES) throw new Error(`Send up to ${MAX_IMAGES} images at a time.`);

  const images = attachments.map(({ mediaType, data }: any) => {
    if (!IMAGE_TYPES.has(mediaType) || typeof data !== 'string') throw new Error('Only JPEG, PNG, WebP and GIF images can be sent.');
    return { type: 'image', source: { type: 'base64', media_type: mediaType, data } };
  });
  const bytes = images.reduce((total, image) => total + image.source.data.length * 0.75, 0);
  if (bytes > MAX_TOTAL_BYTES) throw new Error('These images are too large. Send less than 3 MB in total.');
  return message ? [...images, { type: 'text', text: message }] : images;
}
