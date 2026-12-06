# Notice

This skill is original text, and the `video_assets` and `video_compose` tools it drives are original code. Their methodology (a video made in phases that each leave a validated artifact on disk, human gates before spending and before rendering, a declared determinism for every operation, a check of the configured options before any work, a sample of the narration before the batch) is inspired by OpenMontage by OpenMontage Inc., licensed under AGPL-3.0: https://github.com/OpenMontageInc/OpenMontage

Local clip generation extends that methodology with four more ideas taken from the same source, in our own code and our own words: a single sample before any batch, an approval gate before a generation spends the machine's time, provenance recorded on a generated asset (model, seed, frames, size and duration, and no licence it does not have), and one option per production so a piece is all stock or all generated and never a mix.

Writing the prompt is its own discipline, and five more ideas come from the same source, again in our own words: a prompt that fills every slot on purpose, a visible cause written in place of a mood word, an identity anchored by the same short list of attributes in every clip that shows it, a self-review of the draft before anything is generated, and a sample approved before a batch with a cap on the takes.

No OpenMontage code or text is redistributed here, and the OpenMontage name is used only for attribution.
