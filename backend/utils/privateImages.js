const { cloudinary, uploadImageBuffer } = require('./cloudinary');

// Imagenes que no debe ver cualquiera con el enlace (pruebas de una resena;
// despues, documentos de choferes). En Cloudinary van como `authenticated`: no
// tienen URL publica, y el enlace que recibe el admin caduca.
const LINK_SECONDS = 60 * 60;
const FORMATS = ['jpg', 'png', 'webp'];
const folderOf = (userId) => `reservas-app/private/${userId}`;

async function uploadPrivateImage(buffer, userId) {
  const { public_id: publicId, format } = await uploadImageBuffer(buffer, folderOf(userId), { type: 'authenticated' });
  return { public_id: publicId, format };
}

// Solo valen las que subio el propio usuario; null si alguna no lo es.
function ownPrivateImages(images, userId, max) {
  if (images === undefined) return [];
  if (!Array.isArray(images) || images.length > max) return null;
  const prefix = `${folderOf(userId)}/`;
  const clean = images.map((img) => ({ public_id: String(img?.public_id), format: String(img?.format) }));
  const valid = clean.every((img) => img.public_id.startsWith(prefix)
    && /^[A-Za-z0-9_-]{1,100}$/.test(img.public_id.slice(prefix.length)) && FORMATS.includes(img.format));
  return valid ? clean : null;
}

const privateImageUrl = ({ public_id: publicId, format }) => cloudinary.utils.private_download_url(publicId, format, {
  resource_type: 'image', type: 'authenticated', attachment: false, expires_at: Math.floor(Date.now() / 1000) + LINK_SECONDS,
});

module.exports = { uploadPrivateImage, ownPrivateImages, privateImageUrl };
