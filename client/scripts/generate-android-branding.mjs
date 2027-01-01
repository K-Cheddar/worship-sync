import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const clientDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceDirectory = path.join(clientDirectory, "public");
const defaultResourceDirectory = path.join(
  clientDirectory,
  "android",
  "app",
  "src",
  "main",
  "res",
);

export const ANDROID_BRAND_BACKGROUND = "#2B3443";

const densities = [
  { name: "mdpi", scale: 1 },
  { name: "hdpi", scale: 1.5 },
  { name: "xhdpi", scale: 2 },
  { name: "xxhdpi", scale: 3 },
  { name: "xxxhdpi", scale: 4 },
];

const dimensions = (dp, scale) => Math.round(dp * scale);

const makeLogo = async (sourcePath, maxWidth, maxHeight) =>
  sharp(sourcePath)
    .trim({ background: { r: 0, g: 0, b: 0, alpha: 0 }, threshold: 8 })
    .resize(maxWidth, maxHeight, {
      fit: "contain",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();

const renderCanvas = ({
  width,
  height,
  background = ANDROID_BRAND_BACKGROUND,
  circle = false,
  overlay,
}) => {
  const composites = [];
  if (circle) {
    composites.push({
      input: Buffer.from(
        `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><circle cx="${width / 2}" cy="${height / 2}" r="${width / 2}" fill="${background}"/></svg>`,
      ),
    });
  }
  if (overlay) composites.push({ input: overlay, gravity: "center" });
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: circle || !background
        ? { r: 0, g: 0, b: 0, alpha: 0 }
        : background,
    },
  })
    .composite(composites)
    .png();
};

const writeLegacyIcons = async (resourceDirectory, density, size) => {
  const iconSource = path.join(sourceDirectory, "logo512.png");
  const legacyMark = await makeLogo(iconSource, Math.round(size * 0.82), Math.round(size * 0.82));
  const roundMark = await makeLogo(iconSource, Math.round(size * 0.66), Math.round(size * 0.66));
  const mipmapDirectory = path.join(resourceDirectory, `mipmap-${density}`);
  await mkdir(mipmapDirectory, { recursive: true });
  await Promise.all([
    renderCanvas({ width: size, height: size, overlay: legacyMark })
      .toFile(path.join(mipmapDirectory, "ic_launcher.png")),
    renderCanvas({ width: size, height: size, circle: true, overlay: roundMark })
      .toFile(path.join(mipmapDirectory, "ic_launcher_round.png")),
  ]);
};

const writeAdaptiveForeground = async (resourceDirectory, density, size) => {
  const iconSource = path.join(sourceDirectory, "logo512.png");
  const foreground = await makeLogo(iconSource, Math.round(size * 0.62), Math.round(size * 0.62));
  const mipmapDirectory = path.join(resourceDirectory, `mipmap-${density}`);
  await mkdir(mipmapDirectory, { recursive: true });
  await renderCanvas({ width: size, height: size, background: null, overlay: foreground })
    .toFile(path.join(mipmapDirectory, "ic_launcher_foreground.png"));
};

const writeSplash = async (resourceDirectory, folder, width, height, sourceName, scale) => {
  const splashSource = path.join(sourceDirectory, sourceName);
  const logo = await makeLogo(
    splashSource,
    Math.round(width * scale.width),
    Math.round(height * scale.height),
  );
  const drawableDirectory = path.join(resourceDirectory, folder);
  await mkdir(drawableDirectory, { recursive: true });
  await renderCanvas({ width, height, overlay: logo })
    .toFile(path.join(drawableDirectory, "splash.png"));
};

export const generateAndroidBranding = async (
  resourceDirectory = defaultResourceDirectory,
) => {
  for (const density of densities) {
    const scale = density.scale;
    await writeLegacyIcons(resourceDirectory, density.name, dimensions(48, scale));
    await writeAdaptiveForeground(resourceDirectory, density.name, dimensions(108, scale));

    const landscapeWidth = dimensions(480, scale);
    const landscapeHeight = dimensions(320, scale);
    await writeSplash(
      resourceDirectory,
      `drawable-land-${density.name}`,
      landscapeWidth,
      landscapeHeight,
      "logo-wide-container.png",
      { width: 0.9, height: 0.76 },
    );

    const portraitWidth = dimensions(320, scale);
    const portraitHeight = dimensions(480, scale);
    await writeSplash(
      resourceDirectory,
      `drawable-port-${density.name}`,
      portraitWidth,
      portraitHeight,
      "WorshipSyncImage.png",
      { width: 0.82, height: 0.56 },
    );
  }

  await writeSplash(
    resourceDirectory,
    "drawable",
    480,
    320,
    "logo-wide-container.png",
    { width: 0.9, height: 0.76 },
  );

  return resourceDirectory;
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await generateAndroidBranding();
}
