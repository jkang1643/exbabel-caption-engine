/**
 * Smart Sentence Segmenter
 * 
 * Monitors streaming text, detects sentence boundaries, and manages live display
 * to prevent text from growing indefinitely while keeping the UX smooth.
 */

export interface SentenceSegmenterOptions {
    maxSentences?: number;
    maxChars?: number;
    maxTimeMs?: number;
    onFlush?: (sentences: string[]) => void;
}

export interface SegmenterState {
    liveText: string;
    sentenceCount: number;
    charCount: number;
    ageMs: number;
}

export interface ProcessResult {
    liveText: string;
    flushedSentences: string[];
}

export class SentenceSegmenter {
    private maxSentences: number;
    private maxChars: number;
    private maxTimeMs: number;
    private onFlush: (sentences: string[]) => void;

    private liveText: string;
    private flushedText: string;
    private cumulativeText: string;
    private lastUpdateTime: number;
    private lastPartialTime: number;

    constructor(options: SentenceSegmenterOptions = {}) {
        this.maxSentences = options.maxSentences || 10;  // Max sentences in live view
        this.maxChars = options.maxChars || 2000;        // Force flush after this many chars
        this.maxTimeMs = options.maxTimeMs || 15000;     // Force flush after 15 seconds

        this.onFlush = options.onFlush || (() => { });

        // State
        this.liveText = '';           // Current accumulated text
        this.flushedText = '';        // Text that has already been flushed (to prevent duplicates)
        this.cumulativeText = '';     // Full cumulative text from OpenAI (for overlap detection)
        this.lastUpdateTime = Date.now();
        this.lastPartialTime = Date.now();  // Track when last partial was processed
    }

    /**
     * Find overlap between the end of old text and the start of new text
     * This handles OpenAI's cumulative transcription
     */
    private findOverlap(oldText: string, newText: string): number {
        if (!oldText || !newText) return 0;

        const minLen = Math.min(oldText.length, newText.length);

        // Try progressively smaller suffixes of oldText against prefixes of newText
        for (let i = minLen; i > 20; i--) { // Min 20 chars overlap to avoid false matches
            const oldSuffix = oldText.slice(-i);
            if (newText.startsWith(oldSuffix)) {
                return i;
            }
        }

        return 0;
    }

    /**
     * Detect sentence boundaries in text
     * Returns array of sentences (including incomplete last sentence)
     */
    private detectSentences(text: string): string[] {
        if (!text) return [];

        // Regex to split on sentence endings (., !, ?, …) followed by space or end
        // Preserve the punctuation with the sentence
        const sentenceRegex = /[^.!?…]+[.!?…]+[\s]*/g;
        const matches = text.match(sentenceRegex) || [];

        // Check if text ends with incomplete sentence
        const lastMatch = matches[matches.length - 1];
        const hasIncompleteSentence = lastMatch ? !text.endsWith(lastMatch.trim()) : text.length > 0;

        const result = [...matches]; // Clone matches to avoid side effects if modifying

        if (hasIncompleteSentence) {
            // Extract the incomplete part
            const completeText = matches.join('');
            const incompletePart = text.substring(completeText.length);
            if (incompletePart.trim()) {
                result.push(incompletePart);
            }
        }

        return result.map(s => s.trim()).filter(s => s.length > 0);
    }

    /**
     * Check if a sentence is complete (ends with punctuation)
     */
    private isComplete(sentence: string): boolean {
        if (!sentence) return false;
        const trimmed = sentence.trim();
        return /[.!?…]$/.test(trimmed);
    }

    /**
     * Process incoming partial text (cumulative from OpenAI)
     * Returns: { liveText, flushedSentences }
     */
    public processPartial(cumulativeText: string): ProcessResult {
        const now = Date.now();

        // Update last partial time
        this.lastPartialTime = now;

        // Step 1: Detect if this is a new turn (text got shorter = VAD pause)
        if (this.cumulativeText && cumulativeText.length < this.cumulativeText.length * 0.5) {
            console.log(`[Segmenter] 🔄 New turn detected (text reset from ${this.cumulativeText.length} → ${cumulativeText.length})`);
            this.cumulativeText = '';
            this.flushedText = '';
        }

        // Step 2: Find overlap between previous cumulative and new cumulative
        const overlap = this.findOverlap(this.cumulativeText, cumulativeText);

        // Step 3: Extract only the NEW delta (text after overlap)
        const delta = overlap > 0 ? cumulativeText.slice(overlap).trim() : cumulativeText;

        if (overlap > 0) {
            console.log(`[Segmenter] ✂️ Overlap detected: ${overlap} chars, delta: "${delta.substring(0, 40)}..."`);
        }

        // Update cumulative tracker
        this.cumulativeText = cumulativeText;

        // Step 4: Check CUMULATIVE text for sentence count BEFORE stripping
        // This is critical - we need to detect 3+ sentences in the full cumulative stream
        const allSentences = this.detectSentences(cumulativeText);
        const allCompleteSentences = allSentences.filter(s => this.isComplete(s));

        // Step 4.5: In catch-up mode with reduced thresholds, be more aggressive about flushing
        // If we have a lot of text and many sentences, flush more aggressively
        // This happens after updating cumulativeText so we have the latest data
        const isCatchUpMode = this.maxSentences <= 5 || this.maxChars <= 1000;

        // Helper for short sentence logic
        const MIN_SENTENCE_LENGTH = 25;

        if (isCatchUpMode && allCompleteSentences.length >= 2 && cumulativeText.length > 500) {
            // In catch-up mode, flush after just 2 sentences instead of waiting for maxSentences
            const numToFlush = Math.max(1, allCompleteSentences.length - 1); // Keep only the latest sentence
            const candidateFlush = allCompleteSentences.slice(0, numToFlush);

            const catchUpFlushed = candidateFlush.filter((sentence, index) => {
                const trimmed = sentence.trim();
                const alreadyFlushed = this.flushedText.includes(trimmed);
                const isShort = trimmed.length < MIN_SENTENCE_LENGTH;
                const isMostRecent = index === candidateFlush.length - 1;

                // Don't flush very short recent sentences (likely fragments)
                if (isShort && isMostRecent) {
                    console.log(`[Segmenter] ⏸️ SKIP SHORT FRAGMENT (CATCH-UP): "${trimmed}" (${trimmed.length} chars) - likely part of larger sentence`);
                    return false;
                }

                return !alreadyFlushed;
            });

            if (catchUpFlushed.length > 0) {
                this.flushedText += ' ' + catchUpFlushed.join(' ');
                this.flushedText = this.flushedText.trim();
                console.log(`[Segmenter] 🚀 CATCH-UP FLUSH: ${catchUpFlushed.length} sentence(s) → history (catch-up mode)`);
                this.onFlush(catchUpFlushed);
                this.lastUpdateTime = now;
            }
        }

        // DEBUG: Log sentence count
        console.log(`[Segmenter] 📊 CUMULATIVE has ${allCompleteSentences.length} complete sentences (max: ${this.maxSentences})`);
        if (allCompleteSentences.length > 0) {
            console.log(`[Segmenter] 📝 Sentences: ${allCompleteSentences.map(s => s.substring(0, 30) + '...').join(' | ')}`);
        }

        let flushedSentences: string[] = [];

        // RULE 1: If CUMULATIVE has >= maxSentences complete sentences, flush oldest ones
        // This simulates a "pause" - send to history and clear live view
        if (allCompleteSentences.length >= this.maxSentences) {
            // Flush the first N sentences (where N = total - max + 1)
            const numToFlush = allCompleteSentences.length - this.maxSentences + 1;
            const candidateFlush = allCompleteSentences.slice(0, numToFlush);

            // CRITICAL: Don't auto-flush if partial was updated very recently (< 3 seconds)
            const timeSinceLastPartial = now - this.lastPartialTime;
            const RECENT_PARTIAL_WINDOW_MS = 3000; // 3 seconds - finals typically arrive within this window
            const isVeryRecentPartial = timeSinceLastPartial < RECENT_PARTIAL_WINDOW_MS;

            const isRecentShortSentence = (sentence: string, index: number) => {
                const isShort = sentence.trim().length < MIN_SENTENCE_LENGTH;
                const isMostRecent = index === candidateFlush.length - 1;
                return isShort && isMostRecent;
            };

            // DEDUPLICATE: Only flush sentences NOT already in flushedText
            flushedSentences = candidateFlush.filter((sentence, index) => {
                const trimmed = sentence.trim();
                const alreadyFlushed = this.flushedText.includes(trimmed);
                const isShortFragment = isRecentShortSentence(sentence, index);
                const isMostRecentSentence = index === candidateFlush.length - 1;

                // Don't flush the most recent sentence if partial was updated very recently
                if (isVeryRecentPartial && isMostRecentSentence) {
                    console.log(`[Segmenter] ⏸️ SKIP RECENT PARTIAL: "${trimmed.substring(0, 50)}..." (${timeSinceLastPartial}ms ago) - might be extended by final`);
                    return false;
                }

                if (isShortFragment) {
                    console.log(`[Segmenter] ⏸️ SKIP SHORT FRAGMENT: "${trimmed}" (${trimmed.length} chars) - likely part of larger sentence`);
                    return false;
                }

                return !alreadyFlushed;
            });

            if (flushedSentences.length > 0) {
                // Track what we flushed to prevent duplicates
                this.flushedText += ' ' + flushedSentences.join(' ');
                this.flushedText = this.flushedText.trim();

                console.log(`[Segmenter] 📦 AUTO-FLUSH: ${flushedSentences.length} NEW sentence(s) → history`);
                console.log(`[Segmenter] 🎯 Flushed text length now: ${this.flushedText.length} chars`);
            } else {
                console.log(`[Segmenter] ⏭️ SKIP: All ${candidateFlush.length} sentences already flushed or filtered`);
                flushedSentences = []; // Clear to prevent onFlush trigger
            }
        }

        // RULE 2: If cumulative text exceeds maxChars, force flush complete sentences
        else if (cumulativeText.length > this.maxChars && allCompleteSentences.length > 0) {
            // CRITICAL: Don't auto-flush if partial was updated very recently (< 3 seconds)
            const timeSinceLastPartial = now - this.lastPartialTime;
            const RECENT_PARTIAL_WINDOW_MS = 3000;
            const isVeryRecentPartial = timeSinceLastPartial < RECENT_PARTIAL_WINDOW_MS;

            // DEDUPLICATE: Only flush NEW sentences that are not short fragments
            flushedSentences = allCompleteSentences.filter((sentence, index) => {
                const trimmed = sentence.trim();
                const alreadyFlushed = this.flushedText.includes(trimmed);
                const isShort = trimmed.length < MIN_SENTENCE_LENGTH;
                const isMostRecent = index === allCompleteSentences.length - 1;

                // Don't flush the most recent sentence if partial was updated very recently
                if (isVeryRecentPartial && isMostRecent) {
                    console.log(`[Segmenter] ⏸️ SKIP RECENT PARTIAL (CHAR-FLUSH): "${trimmed.substring(0, 50)}..." (${timeSinceLastPartial}ms ago) - might be extended by final`);
                    return false;
                }

                // Don't flush very short recent sentences (likely fragments)
                if (isShort && isMostRecent) {
                    console.log(`[Segmenter] ⏸️ SKIP SHORT FRAGMENT (CHAR-FLUSH): "${trimmed}" (${trimmed.length} chars) - likely part of larger sentence`);
                    return false;
                }

                return !alreadyFlushed;
            });

            if (flushedSentences.length > 0) {
                this.flushedText += ' ' + flushedSentences.join(' ');
                this.flushedText = this.flushedText.trim();

                console.log(`[Segmenter] 📦 CHAR-FLUSH: ${flushedSentences.length} NEW sentence(s) → history (exceeded ${this.maxChars} chars)`);
            }
        }

        // RULE 3: If too much time has passed, flush all complete sentences
        else if (now - this.lastUpdateTime > this.maxTimeMs && allCompleteSentences.length > 0) {
            // CRITICAL: Don't auto-flush if partial was updated very recently (< 3 seconds)
            const timeSinceLastPartial = now - this.lastPartialTime;
            const RECENT_PARTIAL_WINDOW_MS = 3000;
            const isVeryRecentPartial = timeSinceLastPartial < RECENT_PARTIAL_WINDOW_MS;

            // DEDUPLICATE: Only flush NEW sentences that are not short fragments
            flushedSentences = allCompleteSentences.filter((sentence, index) => {
                const trimmed = sentence.trim();
                const alreadyFlushed = this.flushedText.includes(trimmed);
                const isShort = trimmed.length < MIN_SENTENCE_LENGTH;
                const isMostRecent = index === allCompleteSentences.length - 1;

                // Don't flush the most recent sentence if partial was updated very recently
                if (isVeryRecentPartial && isMostRecent) {
                    console.log(`[Segmenter] ⏸️ SKIP RECENT PARTIAL (TIME-FLUSH): "${trimmed.substring(0, 50)}..." (${timeSinceLastPartial}ms ago) - might be extended by final`);
                    return false;
                }

                // Don't flush very short recent sentences (likely fragments)
                if (isShort && isMostRecent) {
                    console.log(`[Segmenter] ⏸️ SKIP SHORT FRAGMENT (TIME-FLUSH): "${trimmed}" (${trimmed.length} chars) - likely part of larger sentence`);
                    return false;
                }

                return !alreadyFlushed;
            });

            if (flushedSentences.length > 0) {
                this.flushedText += ' ' + flushedSentences.join(' ');
                this.flushedText = this.flushedText.trim();

                console.log(`[Segmenter] 📦 TIME-FLUSH: ${flushedSentences.length} NEW sentence(s) → history (exceeded ${this.maxTimeMs}ms)`);
                this.lastUpdateTime = now;
            }
        }

        // Trigger flush callback if we have sentences to flush
        if (flushedSentences.length > 0) {
            this.onFlush(flushedSentences);
            this.lastUpdateTime = now;
        }

        // Step 5: NOW strip flushed content from cumulative to show live display
        if (this.flushedText) {
            if (cumulativeText.includes(this.flushedText)) {
                const flushedIndex = cumulativeText.lastIndexOf(this.flushedText);
                const afterFlushed = cumulativeText.substring(flushedIndex + this.flushedText.length).trim();
                this.liveText = afterFlushed;
                console.log(`[Segmenter] 📍 Live display stripped to: "${afterFlushed.substring(0, 50)}..." (${afterFlushed.length} chars)`);
            } else {
                this.liveText = cumulativeText;
            }
        } else {
            this.liveText = cumulativeText;
        }

        return {
            liveText: this.liveText,
            flushedSentences
        };
    }

    /**
     * Process final text (when speaker pauses)
     * Moves ONLY NEW text to history (deduplicates already-flushed content)
     */
    public processFinal(finalText: string, options: { isForced?: boolean } = {}): ProcessResult {
        const isForced = options.isForced === true;
        let textToFlush: string = finalText;

        console.log(`[Segmenter] 📝 Processing final: "${finalText.substring(0, 50)}..." (flushedText length: ${this.flushedText?.length || 0})`);

        const MIN_SENTENCE_LENGTH = 25;
        const finalTextTrimmed = finalText.trim();
        const isCompleteSentence = this.isComplete(finalTextTrimmed);
        const isShort = finalTextTrimmed.length < MIN_SENTENCE_LENGTH;

        if (!isForced && isShort && !isCompleteSentence) {
            console.log(`[Segmenter] ⏸️ SKIP SHORT FRAGMENT FINAL: "${finalTextTrimmed}" (${finalTextTrimmed.length} chars) - likely part of larger sentence`);
            // Don't commit, but also don't reset state - keep it for potential extension
            return {
                liveText: this.liveText,
                flushedSentences: []
            };
        }

        if (!isForced && isShort && isCompleteSentence) {
            console.log(`[Segmenter] ✅ Accepting short complete sentence: "${finalTextTrimmed}" (${finalTextTrimmed.length} chars)`);
        }

        if (!isForced) {
            const finalTextTrimmed = finalText.trim();

            // IMPROVED DEDUPLICATION: Check if final extends previously flushed text
            if (this.flushedText) {
                const flushedTrimmed = this.flushedText.trim();

                // Case 1: Final includes all of flushed text
                if (finalTextTrimmed.includes(flushedTrimmed)) {
                    textToFlush = finalTextTrimmed.replace(flushedTrimmed, '').trim();
                    // If replacement resulted in empty or very short text, check if final just extends flushed
                    if (!textToFlush || textToFlush.length < 10) {
                        // Final might just be an extension
                        if (finalTextTrimmed.startsWith(flushedTrimmed)) {
                            textToFlush = finalTextTrimmed.substring(flushedTrimmed.length).trim();
                            console.log(`[Segmenter] ✅ FINAL: Extends flushed text, keeping only extension: "${textToFlush.substring(0, 40)}..."`);
                        } else {
                            textToFlush = finalTextTrimmed;
                        }
                    } else {
                        console.log(`[Segmenter] ✅ FINAL: Deduplicating (${flushedTrimmed.length} chars already flushed)`);
                    }
                }
                // Case 2: Final starts with flushed text
                else if (finalTextTrimmed.startsWith(flushedTrimmed)) {
                    textToFlush = finalTextTrimmed.substring(flushedTrimmed.length).trim();
                    console.log(`[Segmenter] ✅ FINAL: Extends flushed text, keeping only extension: "${textToFlush.substring(0, 40)}..."`);
                }
                // Case 3: Check for sentence-level overlap
                else {
                    const flushedSentences = this.detectSentences(flushedTrimmed);

                    let foundOverlap = false;
                    for (const flushedSentence of flushedSentences) {
                        if (this.isComplete(flushedSentence) && finalTextTrimmed.startsWith(flushedSentence.trim())) {
                            textToFlush = finalTextTrimmed.substring(flushedSentence.trim().length).trim();
                            console.log(`[Segmenter] ✅ FINAL: Extends flushed sentence, keeping only extension: "${textToFlush.substring(0, 40)}..."`);
                            foundOverlap = true;
                            break;
                        }
                    }

                    // If no sentence-level overlap found, check for character-level overlap
                    if (!foundOverlap) {
                        const overlap = this.findOverlap(flushedTrimmed, finalTextTrimmed);
                        if (overlap > 0) {
                            textToFlush = finalTextTrimmed.substring(overlap).trim();
                            console.log(`[Segmenter] ✂️ FINAL: Found ${overlap} char overlap, keeping delta: "${textToFlush.substring(0, 40)}..."`);
                        }
                    }
                }
            }

            // If textToFlush is empty after deduplication, check if finalText is substantially different
            if (!textToFlush || textToFlush.length < 10) {
                const finalTextTrimmed = finalText.trim();
                const isCompleteSentence = this.isComplete(finalTextTrimmed);
                const isShortComplete = finalTextTrimmed.length < 25 && isCompleteSentence;
                const isSubstantial = finalText.length > 10;

                if ((isSubstantial || isShortComplete) && (!this.flushedText || !this.flushedText.includes(finalText))) {
                    if (isShortComplete) {
                        console.log(`[Segmenter] ⚠️ After dedup, using short complete sentence as fallback: "${finalTextTrimmed}" (${finalTextTrimmed.length} chars)`);
                    } else {
                        console.log(`[Segmenter] ⚠️ After dedup, text too short (${textToFlush?.length || 0} chars). Using full finalText as fallback.`);
                    }
                    textToFlush = finalText;
                }
            }
        } else {
            textToFlush = finalText.trim();
            console.log('[Segmenter] ⚠️ Forced final detected - using lenient deduplication');
        }

        const sentences = this.detectSentences(textToFlush);

        let newSentences: string[] = [];
        if (isForced) {
            // For forced finals, use normalized comparison
            const textToFlushTrimmed = textToFlush ? textToFlush.trim() : '';
            const textNormalized = textToFlushTrimmed.toLowerCase().replace(/[.,!?;:'"]/g, ' ').replace(/\s+/g, ' ').trim();
            const flushedNormalized = this.flushedText ? this.flushedText.toLowerCase().replace(/[.,!?;:'"]/g, ' ').replace(/\s+/g, ' ').trim() : '';

            const normalizeSentence = (s: string) => s.trim().toLowerCase().replace(/[.,!?;:'"]/g, ' ').replace(/\s+/g, ' ').trim();

            const isFullTextDuplicate = flushedNormalized && (
                flushedNormalized === textNormalized ||
                (textNormalized.length <= 25 && flushedNormalized.includes(textNormalized)) ||
                (textNormalized.length > 10 && (
                    flushedNormalized.includes(textNormalized) ||
                    textNormalized.includes(flushedNormalized) ||
                    (textNormalized.length > 20 && flushedNormalized.length > 20 &&
                        textNormalized.substring(0, Math.min(80, textNormalized.length)) ===
                        flushedNormalized.substring(0, Math.min(80, flushedNormalized.length)))
                ))
            );

            if (isFullTextDuplicate) {
                console.log(`[Segmenter] ⏭️ SKIP DUPLICATE FORCED FINAL (normalized match): "${textToFlushTrimmed.substring(0, 50)}..." (already in flushedText)`);
                newSentences = [];
            } else {
                newSentences = sentences.filter(s => {
                    const trimmed = s.trim();
                    if (trimmed.length === 0) return false;

                    if (flushedNormalized) {
                        const sentenceNormalized = normalizeSentence(trimmed);
                        if ((sentenceNormalized.length <= 25 && flushedNormalized.includes(sentenceNormalized)) ||
                            (sentenceNormalized.length > 10 && (
                                flushedNormalized.includes(sentenceNormalized) ||
                                sentenceNormalized.includes(flushedNormalized.substring(0, Math.min(100, flushedNormalized.length)))
                            ))) {
                            return false;
                        }
                    }
                    return true;
                });

                const isCompleteSentence = textToFlushTrimmed ? this.isComplete(textToFlushTrimmed) : false;
                const isShortComplete = textToFlushTrimmed.length < 25 && isCompleteSentence;
                const isSubstantial = textToFlushTrimmed.length > 10;

                if (newSentences.length === 0 && textToFlush && (isSubstantial || isShortComplete)) {
                    const isDuplicate = flushedNormalized && (
                        flushedNormalized === textNormalized ||
                        (textNormalized.length <= 25 && flushedNormalized.includes(textNormalized)) ||
                        (textNormalized.length > 10 && (
                            flushedNormalized.includes(textNormalized) ||
                            textNormalized.includes(flushedNormalized)
                        ))
                    );

                    if (!isDuplicate) {
                        newSentences = [textToFlush];
                        if (isShortComplete) {
                            console.log(`[Segmenter] ✅ Adding short complete sentence as forced final fallback: "${textToFlushTrimmed}"`);
                        } else {
                            console.log(`[Segmenter] ✅ Adding forced final as fallback (not in flushedText): "${textToFlushTrimmed.substring(0, 50)}..."`);
                        }
                    } else {
                        console.log(`[Segmenter] ⏭️ SKIP DUPLICATE FORCED FINAL (fallback check): "${textToFlushTrimmed.substring(0, 50)}..." (already in flushedText)`);
                    }
                }
            }

            if (newSentences.length > 0) {
                this.flushedText += ' ' + newSentences.join(' ');
                this.flushedText = this.flushedText.trim();
            }
        } else {
            newSentences = sentences.filter(s => {
                const trimmed = s.trim();
                return trimmed.length > 0 && (!this.flushedText || !this.flushedText.includes(trimmed));
            });

            if (newSentences.length > 0) {
                this.flushedText += ' ' + newSentences.join(' ');
                this.flushedText = this.flushedText.trim();
            } else if (textToFlush && textToFlush.length > 10) {
                console.log(`[Segmenter] ⚠️ No sentences detected but text substantial (${textToFlush.length} chars). Adding as single entry.`);
                newSentences.push(textToFlush);
                this.flushedText += ' ' + textToFlush;
                this.flushedText = this.flushedText.trim();
            }
        }

        this.liveText = '';
        this.cumulativeText = ''; // Reset cumulative for next utterance
        this.lastUpdateTime = Date.now();

        console.log(`[Segmenter] ✅ FINAL: Moving ${newSentences.length} NEW sentence(s) to history (total flushed: ${this.flushedText.length} chars)`);

        return {
            liveText: '',
            flushedSentences: newSentences
        };
    }

    /**
     * Reset the segmenter
     */
    public reset(): void {
        this.liveText = '';
        this.flushedText = '';
        this.cumulativeText = '';
        this.lastUpdateTime = Date.now();
    }

    /**
     * Soft reset - clear live state but keep deduplication memory
     * Use this between short pauses in the same conversation
     */
    public softReset(): void {
        this.liveText = '';
        this.cumulativeText = '';
        this.lastUpdateTime = Date.now();
        // Keep flushedText for deduplication
    }

    /**
     * Hard reset - clear everything including deduplication memory
     * Use this when starting a completely new session
     */
    public hardReset(): void {
        this.reset();
    }

    /**
     * Get current state
     */
    public getState(): SegmenterState {
        const sentences = this.detectSentences(this.liveText);
        return {
            liveText: this.liveText,
            sentenceCount: sentences.length,
            charCount: this.liveText.length,
            ageMs: Date.now() - this.lastUpdateTime
        };
    }
}
