# Keyno — Local Voice Dictation Domain Glossary

Domain vocabulary for personal desktop voice dictation at the active system cursor: converting natural speech—complete with pauses, filler words, and mid-sentence self-corrections—into clean, ready-to-paste written text entirely on-device.

## Core Text Flow

**Dictation**:
A single continuous spoken utterance from trigger activation to completion, intended to produce text inserted directly at the user's current cursor focus.
_Avoid_: voice message, chat prompt, audio recording file

**Raw Transcript**:
The literal, verbatim text produced from a **Dictation**, still containing **Fillers**, hesitation repetitions, and unresolved **Self-Corrections**.
_Avoid_: recognition output, rough draft

**Filler**:
Non-semantic vocal hesitations or verbal tics during **Dictation** (e.g., "um", "uh", "like", "嗯", "啊", "那个") that should be removed during **Utterance Polishing**.
_Avoid_: stop words, background noise

**Self-Correction**:
When the speaker revises or overrides an earlier phrase within the same **Dictation** (e.g., "Wednesday afternoon... no, make it Thursday morning"), where only the final confirmed intent should survive.
_Avoid_: undo, voice editing command

**Code-Switching**:
Naturally mixing technical terms, proper nouns, or code identifiers from another language (such as English inside Chinese speech) during **Dictation**, where foreign terms must be preserved verbatim rather than translated.
_Avoid_: bilingual translation, machine translation

**Utterance Polishing**:
The process of transforming a **Raw Transcript** into clean prose—removing **Fillers**, resolving **Self-Corrections**, preserving **Code-Switching**, and restoring punctuation and paragraphing—guided by the **Personal Lexicon**, active **Style Profile**, and **Instruction Immunity**.
_Avoid_: AI continuation, summarization, freeform rewriting

**Polished Text**:
The final written output of **Utterance Polishing**, ready to be injected directly into the user's active input field.
_Avoid_: model reply, generated response

## Trigger & Context Rules

**Hold-to-Dictate**:
A short-utterance input gesture where recording remains active while the trigger key is held down and ends immediately upon key release.
_Avoid_: push-to-talk mode, long-press input

**Hands-Free Dictation**:
A long-form input gesture where a brief tap locks continuous recording without holding the key, and a second tap finishes the **Dictation**.
_Avoid_: toggle mode, auto-recording

**Instruction Immunity**:
The invariant ensuring **Utterance Polishing** always treats spoken content strictly as a **Raw Transcript** to be cleaned—never answering, executing, or expanding it even when phrased as a question or imperative command.
_Avoid_: prompt injection filter, refusal mechanism

**Personal Lexicon**:
A user-maintained list of proper nouns, project codenames, and code identifiers used during **Utterance Polishing** to correct homophones and preserve exact casing.
_Avoid_: hotword list, find-and-replace table

**Style Profile**:
The punctuation, paragraphing, and formality preset matched to the active foreground application (such as instant messaging vs. code/document editors), shaping the tone of the **Polished Text**.
_Avoid_: prompt template, persona
