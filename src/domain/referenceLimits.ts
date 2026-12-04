// Storage limits are independent of the bounded model-reading request size.
import limits from '../../shared/reference-limits.json';
export const MAX_REFERENCE_UNITS=limits.document_units;
export const MAX_REFERENCE_TOTAL=limits.retained_units;
export const MAX_REFERENCE_TEXT_BYTES=limits.text_file_bytes;
