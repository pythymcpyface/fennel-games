Feature: REQ-034 — Admit only categories holding at least two findable zero-scoring answers
  As the Build Tool, I exclude candidate categories lacking at least two findable zero-scoring answers.

  @REQ-034 @AC-034-1
  Scenario: A candidate whose zero-scorers are all unfindable is excluded
    # TEST-059
    Given a candidate category whose only zero-scorers sit at tier 70
    When the Fairness Gate evaluates the category
    Then the category is excluded

  @REQ-034 @AC-034-2
  Scenario: A candidate with a lone findable zero-scorer is excluded
    # TEST-060 (revised 2026-12-16: was "admitted" under the ≥1 rule)
    Given a candidate category with exactly 1 zero-scorer at tier 50
    When the Fairness Gate evaluates the category
    Then the category is excluded

  @REQ-034 @AC-034-3
  Scenario: A candidate with two findable zero-scorers is admitted
    # TEST-060b
    Given a candidate category with 2 zero-scorers at tier 50 and no other gate violations
    When the Fairness Gate evaluates the category
    Then the category is admitted to the Content Pack
