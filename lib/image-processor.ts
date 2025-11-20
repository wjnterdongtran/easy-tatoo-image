import sharp from "sharp";
import {
    ImageSettings,
    SplitImage,
    PAPER_SIZE,
    GRID_SPACING_CM,
    ALIGNMENT_MARK_SIZE_MM,
} from "./types";

/**
 * Calculate final dimensions for the image based on target width in inches
 * Uses 300 DPI as the optimal print resolution
 */
export function calculateDimensions(
    originalWidth: number,
    originalHeight: number,
    targetWidthInches: number
) {
    // Use 300 DPI for optimal print quality
    const OPTIMAL_DPI = 300;
    const aspectRatio = originalHeight / originalWidth;

    // Calculate final dimensions based on target width in inches
    const finalWidthPx = Math.round(targetWidthInches * OPTIMAL_DPI);
    const finalHeightPx = Math.round(finalWidthPx * aspectRatio);

    return {
        width: finalWidthPx,
        height: finalHeightPx,
        dpi: OPTIMAL_DPI,
    };
}

/**
 * Split image into 4 A4 sheets (2x2 grid) that can be reassembled into the original
 *
 * Process:
 * 1. Apply rotation to full image (if needed) - keep original resolution
 * 2. Split into exact 2x2 grid (no overlap) - keep original resolution
 * 3. Rescale each split part to target dimensions so final assembled width = targetWidthInches
 * 4. Ensure parts are aligned to corners for perfect reassembly
 */
export async function splitImageIntoSheets(
    imageBuffer: Buffer,
    settings: ImageSettings
): Promise<{ buffers: Buffer[]; positions: SplitImage["position"][] }> {
    const { targetWidthInches, rotation } = settings;

    // STEP 1: Apply rotation first (to the full image) - keep original resolution
    let processedImage = sharp(imageBuffer);

    if (rotation !== 0) {
        processedImage = processedImage.rotate(rotation, {
            background: { r: 255, g: 255, b: 255, alpha: 1 },
        });
    }

    // Get metadata after rotation
    const rotatedMetadata = await processedImage.metadata();
    const originalWidth = rotatedMetadata.width || 0;
    const originalHeight = rotatedMetadata.height || 0;

    // Convert to buffer for splitting (at original resolution)
    const rotatedBuffer = await processedImage.toBuffer();

    // STEP 2: Split image into exactly 4 equal parts at original resolution
    // Calculate width and height for each quadrant
    const halfWidth = Math.ceil(originalWidth / 2);
    const halfHeight = Math.ceil(originalHeight / 2);

    // Positions for 2x2 grid
    const positions: SplitImage["position"][] = [
        { row: 0, col: 0 }, // Top-left
        { row: 0, col: 1 }, // Top-right
        { row: 1, col: 0 }, // Bottom-left
        { row: 1, col: 1 }, // Bottom-right
    ];

    const buffers: Buffer[] = [];

    // STEP 3: Extract and rescale each sheet
    // Calculate target dimensions for each split part
    // Each part should be targetWidthInches/2 wide so final assembled = targetWidthInches
    const OPTIMAL_DPI = 300;
    const pixelsPerInch = OPTIMAL_DPI;

    // Each split part target width (half of the final assembled width)
    const splitPartTargetWidth = Math.round((targetWidthInches / 2) * pixelsPerInch);

    // Calculate target height based on aspect ratio of each split part
    // Since we split evenly, aspect ratio is the same for all parts
    const splitPartAspectRatio = halfHeight / halfWidth;
    const splitPartTargetHeight = Math.round(splitPartTargetWidth * splitPartAspectRatio);

    for (const pos of positions) {
        const { row, col } = pos;

        // Calculate extraction boundaries - perfect quadrants from original image
        const left = col * halfWidth;
        const top = row * halfHeight;

        // Calculate width and height for this quadrant
        // Last column/row may have fewer pixels if image dimensions are odd
        const extractWidth = Math.min(halfWidth, originalWidth - left);
        const extractHeight = Math.min(halfHeight, originalHeight - top);

        // Extract this section from the rotated image (at original resolution)
        let sheet = sharp(rotatedBuffer).extract({
            left: Math.round(left),
            top: Math.round(top),
            width: Math.round(extractWidth),
            height: Math.round(extractHeight),
        });

        // If this quadrant is smaller than halfWidth/halfHeight, extend it with white padding
        // This ensures all sheets are the same size before rescaling
        if (extractWidth < halfWidth || extractHeight < halfHeight) {
            sheet = sheet.extend({
                right: Math.round(halfWidth - extractWidth),
                bottom: Math.round(halfHeight - extractHeight),
                background: { r: 255, g: 255, b: 255, alpha: 1 },
            });
        }

        // STEP 4: Rescale each split part to target dimensions
        // This ensures when assembled, the final image width = targetWidthInches
        sheet = sheet.resize(splitPartTargetWidth, splitPartTargetHeight, {
            fit: "fill",
            kernel: "lanczos3", // High quality resampling
        });

        const sheetBuffer = await sheet.toBuffer();
        buffers.push(sheetBuffer);
    }

    return { buffers, positions };
}

/**
 * Add grid lines and alignment marks to a sheet
 */
async function addGridAndMarks(
    imageBuffer: Buffer,
    width: number,
    height: number,
    gridSpacingPx: number,
    overlapPx: number,
    position: SplitImage["position"],
    pixelsPerMm: number
): Promise<Buffer> {
    // Create SVG overlay for grid and marks
    const gridLines: string[] = [];

    // Vertical grid lines
    for (let x = 0; x < width; x += gridSpacingPx) {
        gridLines.push(
            `<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="#CCCCCC" stroke-width="1" opacity="0.5"/>`
        );
    }

    // Horizontal grid lines
    for (let y = 0; y < height; y += gridSpacingPx) {
        gridLines.push(
            `<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="#CCCCCC" stroke-width="1" opacity="0.5"/>`
        );
    }

    // Alignment marks (small crosses in overlap zones)
    const markSize = ALIGNMENT_MARK_SIZE_MM * pixelsPerMm;
    const marks: string[] = [];

    // Add corner marks based on position
    const { row, col } = position;

    // Top-left corner (if not at top or left edge)
    if (row > 0 && col > 0) {
        marks.push(createCrossMark(overlapPx / 2, overlapPx / 2, markSize));
    }

    // Top-right corner (if not at top or right edge)
    if (row > 0 && col < 1) {
        marks.push(
            createCrossMark(width - overlapPx / 2, overlapPx / 2, markSize)
        );
    }

    // Bottom-left corner (if not at bottom or left edge)
    if (row < 1 && col > 0) {
        marks.push(
            createCrossMark(overlapPx / 2, height - overlapPx / 2, markSize)
        );
    }

    // Bottom-right corner (if not at bottom or right edge)
    if (row < 1 && col < 1) {
        marks.push(
            createCrossMark(
                width - overlapPx / 2,
                height - overlapPx / 2,
                markSize
            )
        );
    }

    // Create SVG overlay
    const svg = `
    <svg width="${width}" height="${height}">
      ${gridLines.join("\n")}
      ${marks.join("\n")}
    </svg>
  `;

    // Composite the SVG over the image
    const result = await sharp(imageBuffer)
        .composite([
            {
                input: Buffer.from(svg),
                top: 0,
                left: 0,
            },
        ])
        .toBuffer();

    return result;
}

/**
 * Create an SVG cross mark for alignment
 */
function createCrossMark(x: number, y: number, size: number): string {
    const half = size / 2;
    return `
    <g>
      <line x1="${x - half}" y1="${y}" x2="${
        x + half
    }" y2="${y}" stroke="#000000" stroke-width="2"/>
      <line x1="${x}" y1="${y - half}" x2="${x}" y2="${
        y + half
    }" stroke="#000000" stroke-width="2"/>
      <circle cx="${x}" cy="${y}" r="${
        size / 4
    }" fill="none" stroke="#000000" stroke-width="2"/>
    </g>
  `;
}

/**
 * Get image dimensions from buffer
 */
export async function getImageDimensions(
    buffer: Buffer
): Promise<{ width: number; height: number }> {
    const metadata = await sharp(buffer).metadata();
    return {
        width: metadata.width || 0,
        height: metadata.height || 0,
    };
}

/**
 * Validate image file
 */
export function validateImageFile(file: File): {
    valid: boolean;
    error?: string;
} {
    const allowedTypes = ["image/jpeg", "image/png", "image/webp"];

    if (!allowedTypes.includes(file.type)) {
        return {
            valid: false,
            error: "Invalid file type. Please upload a JPG, PNG, or WebP image.",
        };
    }

    const maxSizeMB = 10;
    const maxSizeBytes = maxSizeMB * 1024 * 1024;

    if (file.size > maxSizeBytes) {
        return {
            valid: false,
            error: `File too large. Maximum size is ${maxSizeMB}MB.`,
        };
    }

    return { valid: true };
}
