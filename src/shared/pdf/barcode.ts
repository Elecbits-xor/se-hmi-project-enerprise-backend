import bwipjs from 'bwip-js';
import { logger } from '../../config/logger.js';

/**
 * Barcodes for the server-rendered documents, as inline SVG — through `bwip-js`, the same engine
 * the frontend already draws its labels' 2D codes with (DataMatrix on the part label, PDF417 on
 * the GRN label), so a printed code and the one on screen come from one implementation.
 *
 * SVG on purpose: a vector code stays sharp at any print size, and a blurred edge is the first
 * thing that stops a scanner reading a printed label.
 */

/** The symbologies the documents use. Add one here when a document needs it. */
export type BarcodeType = 'code128' | 'datamatrix' | 'pdf417' | 'qrcode';

/** The 1D codes: drawn to fill their box, since only their width ratio carries data. */
const LINEAR: ReadonlySet<BarcodeType> = new Set(['code128']);

/**
 * `text` as an inline SVG sized by CSS (`width`, `height`, any CSS length). A 1D code stretches to
 * fill the box; a 2D code keeps its proportions inside it, because squashing one breaks it.
 *
 * Empty when `text` cannot be encoded, so a document with an odd value prints without a barcode
 * rather than failing to render at all. Logged, so a code missing from a printed label can be
 * traced to the value that could not be encoded.
 */
export const barcodeSvg = (
  type: BarcodeType,
  text: string,
  size: { width: string; height: string },
): string => {
  let svg: string;
  try {
    svg = bwipjs.toSVG({ bcid: type, text, includetext: false });
  } catch (err) {
    logger.warn(
      { err, type, length: text.length },
      'barcode could not be encoded; printed without it',
    );
    return '';
  }
  const fit = LINEAR.has(type) ? ' preserveAspectRatio="none"' : '';
  return svg.replace(
    '<svg ',
    `<svg role="img"${fit} style="display:block;width:${size.width};height:${size.height}" `,
  );
};
