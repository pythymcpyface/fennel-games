Feature: REQ-037 — Score an out-of-vocabulary answer at its tier fallback
  As the Build Tool, I assign an answer absent from the GloVe vocabulary the mean
  in-vocabulary curve score of its SCOWL tier, so en-GB spellings and recent
  coinages are not mistaken for findable-zero traps.
  # Revised 2026-12-16 from "score 0" — see REFINEMENT-LOG Pass 3.

  @REQ-037 @AC-037-1
  Scenario: An out-of-vocabulary findable answer scores its tier fallback
    # TEST-065
    Given a word at SCOWL tier 50 with GloVe rank null
    When the panel score formula is applied
    Then panelScore equals 2, the tier-50 fallback

  @REQ-037 @REQ-038
  Scenario: An out-of-vocabulary specialist-tier answer still scores zero
    # REQ-038 dominates the fallback rule
    Given a word at SCOWL tier 70 with GloVe rank null
    When the panel score formula is applied
    Then panelScore equals 0
