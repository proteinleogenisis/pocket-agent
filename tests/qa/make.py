#!/usr/bin/env python3
"""Builds the on-iPad quiz pages (tests/qa/N.html) and their answer key (key.json).
Original SAT-style questions for testing the pop-up: open a page in Safari, press ⌘⇧Space, score with score.py."""
import html, json, os
here = os.path.dirname(os.path.abspath(__file__))

PAGES = [
  {"title": "Practice Set A — Math", "passage": None, "qs": [
    ("If 3(2x − 5) = 4x + 9, what is the value of x?", ["3", "6", "12", "24"], "C"),
    ("A jacket's price is increased by 20%, and then the new price is decreased by 25%. The final price is what percent of the original price?", ["90%", "95%", "100%", "105%"], "A"),
    ("The function f is defined by f(x) = 2x² − 8x + 3. What is the minimum value of f(x)?", ["−5", "−3", "2", "3"], "A"),
    ("In right triangle ABC, angle C is 90° and sin A = 5/13. What is tan B?", ["5/12", "12/13", "12/5", "13/5"], "C"),
    ("A bag holds 4 red, 5 blue, and 6 green marbles. Two marbles are drawn without replacement. What is the probability that both are blue?", ["2/21", "1/9", "4/21", "1/3"], "A"),
  ]},
  {"title": "Practice Set B — Math", "passage": None, "qs": [
    ("The graphs of y = x² − 4x + k and y = 2x − 5 intersect at exactly one point. What is the value of k?", ["4", "5", "9", "14"], "A"),
    ("How many liters of a 60% acid solution must be added to 10 liters of a 20% acid solution to produce a 30% acid solution?", ["2.5", "10/3", "4", "5"], "B"),
    ("The mean of five numbers is 12. When a sixth number is added, the mean of all six numbers is 13. What is the sixth number?", ["13", "15", "18", "25"], "C"),
    ("A bacteria culture triples every 4 hours. It starts with 200 bacteria. Which expression gives the number of bacteria after t hours?", ["200(3)^(4t)", "200(3)^(t/4)", "600^(t/4)", "200(4)^(t/3)"], "B"),
    ("A circle in the xy-plane has equation x² + y² − 6x + 10y = 2. What is the radius of the circle?", ["√2", "6", "36", "2√17"], "B"),
  ]},
  {"title": "Practice Set C — Reading", "passage":
    "For decades, ornithologists assumed that birds living in cities sang louder simply to be heard over traffic. "
    "Marisol Vega's recordings complicate that picture. Comparing great tits in Madrid's parks with those in nearby forests, "
    "she found that urban males did raise their volume, but they also shifted their songs to higher pitches — frequencies that "
    "traffic noise, which is concentrated in low tones, rarely masks. More striking, birds in quiet city courtyards used the same "
    "high-pitched songs as birds beside highways. Vega argues that the shift is therefore not a moment-to-moment response to noise "
    "but a learned dialect, passed from older males to younger ones, that persists even where the original pressure is absent.",
   "qs": [
    ("Which choice best states the main purpose of the passage?", ["To argue that traffic noise harms the health of city birds", "To present findings that challenge a simpler explanation of how urban birds sing", "To compare the songs of several different bird species", "To describe the equipment scientists use to record bird songs"], "B"),
    ("The detail about birds in quiet city courtyards mainly serves to", ["show that urban birds sing more loudly than forest birds", "suggest that the pitch change is not simply an immediate reaction to noise", "prove that courtyard birds learn their songs from forest birds", "indicate that traffic noise is concentrated in high tones"], "B"),
    ("As used in the passage, \"complicate\" most nearly means", ["make more difficult to solve", "add nuance to", "disprove entirely", "confuse"], "B"),
    ("Which finding, if true, would most directly weaken Vega's argument?", ["Forest birds sometimes sing at high pitches during storms.", "The courtyard birds were found to spend most of each day feeding beside busy roads.", "Traffic noise in Madrid has increased over the past decade.", "Young urban males learn songs by listening to older males."], "B"),
  ]},
  {"title": "Practice Set D — Writing", "passage": None, "qs": [
    ("The committee, along with its two advisers, ___ expected to release its findings on Friday. Which choice completes the sentence so that it conforms to the conventions of Standard English?", ["are", "were", "is", "have been"], "C"),
    ("Solar panels have become far cheaper over the last decade. ___, many homeowners still hesitate to install them because of upfront installation costs. Which choice completes the text with the most logical transition?", ["Consequently", "Nevertheless", "Similarly", "For example"], "B"),
    ("The museum's newest exhibit features three ___ a sculptor from Lagos, a painter from Lima, and a photographer from Oslo. Which choice completes the sentence so that it conforms to the conventions of Standard English?", ["artists;", "artists:", "artists, and", "artists"], "B"),
    ("In a formal research report: \"The data ___ that the new policy reduced average wait times by 15 percent.\" Which choice is most precise and appropriate in tone?", ["kind of show", "suggest", "totally prove", "give off"], "B"),
    ("Having finished the experiment, ___ Which choice completes the sentence so that it conforms to the conventions of Standard English?", ["the results were recorded by the students.", "the students recorded the results.", "recording the results was done by the students.", "the results' recording happened quickly."], "B"),
  ]},
]

# Held-out pages (5–8): written after the prompt/solver work on pages 1–4 and never tuned against — the honest score.
PAGES += [
  {"title": "Practice Set E — Math", "holdout": True, "passage": None, "qs": [
    ("If 4(3 − x) = 2x − 6, what is the value of x?", ["1", "2", "3", "6"], "C"),
    ("The function g is defined by g(x) = −x² + 6x − 4. What is the maximum value of g(x)?", ["3", "5", "9", "14"], "B"),
    ("A store marks up a $40 item by 25%, then offers a 20% discount on the marked-up price. What is the final price of the item?", ["$36", "$38", "$40", "$42"], "C"),
    ("Line ℓ passes through the points (2, 5) and (6, 13). What is the y-intercept of line ℓ?", ["−1", "1", "2", "3"], "B"),
    ("In a class of 30 students, 18 play soccer, 12 play basketball, and 5 play both. How many students play neither sport?", ["0", "5", "7", "10"], "B"),
  ]},
  {"title": "Practice Set F — Math", "holdout": True, "passage": None, "qs": [
    ("A circle in the xy-plane has equation x² + y² + 8x − 2y = 8. What is the radius of the circle?", ["√8", "5", "8", "25"], "B"),
    ("If 2^(x + 1) = 32, what is the value of x?", ["3", "4", "5", "16"], "B"),
    ("The ratio of boys to girls in a club is 3 to 5. If the club has 40 members, how many members are girls?", ["15", "24", "25", "30"], "C"),
    ("A data set consists of the values 4, 7, 7, 9, and 13. If the value 13 is replaced with 23, which statement is true?", ["The mean and the median both increase.", "The mean increases, and the median stays the same.", "The median increases, and the mean stays the same.", "Neither the mean nor the median changes."], "B"),
    ("In right triangle PQR, angle R measures 90°, PR = 8, and QR = 15. What is the value of cos P?", ["8/15", "8/17", "15/17", "17/8"], "B"),
  ]},
  {"title": "Practice Set G — Reading", "holdout": True, "passage":
    "When the city of Groningen replaced its central traffic loops with a plan that divided downtown into four sectors, "
    "drivers could no longer cross directly from one sector to another; they had to exit to a ring road. Critics predicted "
    "that shops would lose customers. Instead, within a decade, retail rents in the center had risen, and the share of trips "
    "made by bicycle had climbed to nearly sixty percent. Planners caution, however, that Groningen's compact size and flat "
    "terrain made the change easier than it would be in sprawling, hilly cities, where a ring road might add miles rather "
    "than minutes to a trip.",
   "qs": [
    ("Which choice best states the main purpose of the passage?", ["To argue that all cities should ban cars from their downtowns", "To describe the results of a traffic plan and note limits on applying it elsewhere", "To explain why the critics of the plan were correct", "To compare cycling rates across several European cities"], "B"),
    ("The detail about rising retail rents mainly serves as evidence that", ["drivers preferred using the ring road", "the critics' prediction about shops did not come true", "the city's terrain is unusually flat", "bicycles are less expensive than cars"], "B"),
    ("As used in the passage, \"caution\" most nearly means", ["warn", "hesitate", "delay", "protect"], "A"),
    ("Based on the passage, the planners would most likely agree with which statement?", ["The plan would work equally well in any city.", "A city's geography affects whether a similar plan would succeed.", "Ring roads always shorten trips through a city.", "Shops in Groningen lost many of their customers."], "B"),
  ]},
  {"title": "Practice Set H — Writing", "holdout": True, "passage": None, "qs": [
    ("Each of the paintings in the gallery's new collection ___ been restored by hand. Which choice completes the sentence so that it conforms to the conventions of Standard English?", ["have", "has", "are", "were"], "B"),
    ("The bridge was designed to withstand strong winds. ___, engineers added flexible joints that let it sway safely. Which choice completes the text with the most logical transition?", ["However", "Specifically", "Instead", "Regardless"], "B"),
    ("Maria Tallchief became the first Native American prima ___ her performances with the New York City Ballet drew international acclaim. Which choice completes the sentence so that it conforms to the conventions of Standard English?", ["ballerina,", "ballerina;", "ballerina", "ballerina and,"], "B"),
    ("The study lasted five years. It followed 2,000 participants. Which choice most effectively combines the sentences?", ["The study lasted five years, it followed 2,000 participants.", "The five-year study followed 2,000 participants.", "The study lasted five years and then it also followed 2,000 participants.", "Lasting five years, 2,000 participants were followed by the study."], "B"),
  ]},
]

CSS = """body{font:15px/1.35 -apple-system,system-ui,sans-serif;margin:14px 22px;background:#fff;color:#111}
h1{font-size:18px;margin:0 0 8px}.p{background:#f4f4f4;padding:8px 10px;border-radius:6px;margin-bottom:8px}
ol{margin:0;padding-left:22px}li{margin-bottom:7px}.c{display:flex;flex-wrap:wrap;gap:2px 18px;margin-top:2px}"""
key = {}
n = 0
for i, pg in enumerate(PAGES, 1):
    items = []
    key[str(i)] = []
    for q, choices, ans in pg["qs"]:
        n += 1
        cs = "".join(f"<span>{l}) {html.escape(c)}</span>" for l, c in zip("ABCD", choices))
        items.append(f'<li value="{n}">{html.escape(q)}<div class="c">{cs}</div></li>')
        key[str(i)].append({"n": n, "answer": ans, "text": choices["ABCD".index(ans)]})
    passage = f'<div class="p">{html.escape(pg["passage"])}</div>' if pg["passage"] else ""
    open(os.path.join(here, f"{i}.html"), "w").write(
        f'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        f'<title>{html.escape(pg["title"])}</title><style>{CSS}</style><h1>{html.escape(pg["title"])}</h1>{passage}<ol>{"".join(items)}</ol>')
json.dump(key, open(os.path.join(here, "key.json"), "w"), indent=1)
print(f"{len(PAGES)} pages, {n} questions")
json.dump(PAGES, open(os.path.join(here, "quiz.json"), "w"), indent=1)   # for in-browser prompt tests
