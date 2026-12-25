# Snap and Log consumer health data privacy policy

Effective date: December 24, 2026

Snap and Log (snapandlog.com) is run by one person, Joshua Michael Kindy. In this policy, "I" means me and "the app" means Snap and Log: the website and the iPhone app. This page is about your health data: what the app collects, why, where it comes from, who it is shared with, and how to use your rights over it.

## The health data the app collects, and how it is used

| What | Used to |
| --- | --- |
| Your meals: the foods, their amounts and weights, their calories, protein, carbohydrate and fat, the meal's name, your note, the day, the part of the day and the time you logged it | Show your daily totals against your goals, and let you log a meal again |
| Meal photos, kept as a small copy | Show you your meals. The photo is also sent to the AI to estimate the meal, when you ask |
| Packaged foods you save, with the time you saved each: the numbers from nutrition labels you photograph or type (the photos are sent to the AI to be read, and are not kept), your corrections to a product's numbers, and a food database's numbers for a store's own barcode that you said match your food. For a correction or a kept answer, which food database the numbers began as, if any. If I stopped the app showing a label of yours to other people, when. Also the AI's guesses at serving sizes for products you scanned | Log packaged foods |
| Your 30 newest food lookups on "Use up what's left", logged or not: the words you typed, the AI's answer (the foods, their calories, protein, carbohydrate and fat, and its note), when you last used each, and whether you ever logged a meal from it | Answer the same food again without a new AI request |
| Your weight and the day of each weigh-in | Show your progress, and work out your calorie goal and goal date |
| Your height, sex, birth year, activity level, goal weight, goal date, how fast you want to lose weight and the day you started the plan, if you use the calculated plan | Work out your daily calorie goal and the date you reach your goal weight |
| Your calorie and protein goals | Show what is left for the day |
| A waist size and a shirt size, each with the weight it fitted at, if you enter them | Show the weights and dates at which smaller sizes may fit |
| Special dates you add on the Weight screen: the name you give each, its day, and whether it repeats every year. The name is whatever you type, so it can say something about your health, such as "surgery" | Show the weight your plan expects on that day |
| Feedback you send, which may say anything you choose about your health | Fix and improve the app |
| Your reports of food labels other people saved: which label, and when. They can show what you scanned | Look at the label, and stop the app showing it to others |
| A record of each AI request made for you: the day, for most requests the time it began, the model, how much it used (or that the AI's report of that could not be read), whether it was one of your free AI uses for the month, and for some requests that failed, the time they failed. These times can show when you eat | Hold each person to a daily limit, to their free AI uses a month and to a limit on failed requests, know what the AI costs, and fix and improve the app |
| When you last saved a meal or a weight, to the second. It can show when you eat or weigh yourself | Keep the AI uses a day given to people who help test the app for as long as they save one every 30 days, and choose who is given them next |

## Where it comes from

- From you: what you type, photograph and choose in the app.
- From the AI (Claude, made by Anthropic): its estimates of your meals, its readings of nutrition labels and its answers for foods you look up, which you check before saving; and its guesses at serving sizes, which the app marks as guesses.
- From Open Food Facts and USDA FoodData Central: the nutrition numbers of packaged foods you scan.
- From other people who use the app: the numbers from a food label they saved, for a barcode no food database knows.

## How it is processed

The app stores your health data in its database on Microsoft Azure, in the United States (Central US). The database is copied in three ways:

- Every day the app makes a backup of the whole database and keeps it in separate Azure storage (East US 2). Each backup is kept for 90 days, then can still be recovered for up to 30 more: about 120 days in all.
- Every hour Azure itself copies all of the app's files, the database among them, and keeps those copies for up to 30 days in the same data centre as the app. Microsoft does not let this be turned off.
- Copies are kept on my own computer: the deploy step keeps the three newest, and I may download one to find a fault and delete it when I am done. What my AI coding tool reads from one (see Anthropic, below) is also kept in the tool's records on my computer, until the tool or I delete them.

Meal photos are kept apart from the database, in their own Azure storage, also in Central US. Photos saved before 05:42 UTC on 8 December 2026 were kept in the database at first, so the copies above made before they were taken out of it hold them until those copies age out or are replaced; apart from those, the photos are in none of the copies above, and I keep no other copy of them. A browser, or the iPhone app on your phone, keeps its own copy of each photo it shows (the privacy policy says for how long). A deleted photo is deleted from that storage soon after, usually within minutes, and Azure keeps it for 30 days, in which I can recover it; then it is gone.

In the database, meals, weigh-ins, sizes and special dates are kept until you delete them, or delete your account. A food lookup is kept until you remove it, 30 newer ones replace it, or you delete your account. Everything else in the database is kept, at the longest, until you delete your account. The copies above keep it for as long as they last. The app used to keep full birth dates; now it keeps only the year, and copies of the database made before that change hold the full date until they age out or are replaced.

## On what basis the app collects it

Your consent. Before an account is made, the sign-up screen asks you to tick a box of its own, apart from accepting the terms, whose words say what the app collects, what it is used for, what is shown to other people and sent to Anthropic, and how to withdraw. The account is not made unless you tick it. The app records when you agree, and again each time you agree to a new wording, with the time and which wording you agreed to, and keeps every one of these records while your account exists; you can see them all in "Download my data".

An account made before the box existed is asked once, on a screen of its own, when it next opens the app. That screen stands in front of the app's screens except Settings until you agree. Until then the app goes on keeping what you save, as before: Settings stays open, where you can download your data or delete your account instead, and also change your goals and plan, your email address and Google sign-in, and send feedback. If the wording changes, you are asked again, and your earlier agreements stay on record.

To withdraw your consent, delete your account in Settings on the website, "Delete my account" (an account can also be deleted in the iPhone app, and one that signs in only with Apple is deleted there): the collection stops, and your health data is removed from the database at once; the copies above keep it only as long as they last. Or write to me at privacy@snapandlog.com.

## The health data that is shared, and with whom

The app itself shares your health data with these, and no one else.

| Who (kind) | What they get | Why | How to reach them |
| --- | --- | --- | --- |
| Anthropic PBC (the AI service) | When you ask the AI for something: meal photos, photos of nutrition labels and packages, your description of a meal, the weight of the food if you enter it, and the names of foods you look up. Without your asking: the name, brand and calories of a packaged food you scanned that has no serving size, so the AI can guess one. Never your name or account. Separately, when I look at the data to run the app or find and fix a fault, my AI coding tool (Claude Code, made by Anthropic) may read any of it from a copy of the database, with your account, and send what it reads to Anthropic, under Anthropic's consumer terms for my own Claude account, which is set so that Anthropic does not train its models on it | To estimate a meal, read a label, look up a food or guess a serving size for you; and to help me run the app and find and fix faults | https://www.anthropic.com/legal/privacy, privacy@anthropic.com |
| Microsoft (Azure, the host) | All of it, stored, with the daily backups and Azure's own hourly copies; meal photos in their own storage, kept 30 days after they are deleted | To run the app and keep its database, backups and photos | https://go.microsoft.com/fwlink/?linkid=2126612 |
| Cloudflare (the network in front of the app) | All of it, as it passes between your phone and the app | To protect the site and carry it securely | https://www.cloudflare.com/privacypolicy/, privacyquestions@cloudflare.com |
| Resend (the service that sends the app's email), only if you have AI uses a day for helping test the app and a confirmed email address | One email, 7 days or less before those uses would end, which gives the day and time they end: 30 days after you last saved a meal or a weight (or after they were given to you, if that is later), so it shows when that was | To tell you before they end | https://resend.com/legal/privacy-policy, support@resend.com |
| Other people who use Snap and Log | The numbers from a food label you saved for a barcode no food database knows (product name, brand, nutrition numbers, serving size), and any fix you make to them. Never your name, and never that they came from you. They can report the numbers, and I can then stop the app showing them to anyone else | So the next person who scans that barcode can use them | Not applicable |

The other emails the app sends through Resend (to confirm an address, to reset a password, and to say an address is already on an account) carry none of your health data. Google, if you sign in with it, gets none of your meals, weights, photos or anything else you log; it learns that you signed in to Snap and Log. Apple, if you sign in with Apple in the iPhone app, likewise gets none of it, and learns that you signed in to Snap and Log and, if the app tells it when your account is deleted, that the sign-in has ended. Apple, if you test the iPhone app through its TestFlight, gets the app's crash logs and usage information, and any feedback you send through TestFlight, including a screenshot if you choose to attach one, which can show your data; it passes them to me. If you install the app from the App Store, Apple may give me crash data and usage information from people who let it share them with app makers, as totals for groups of people or in another form that does not personally identify you. Open Food Facts and USDA FoodData Central get only a barcode, from the app's server, without who asked.

If you write to support@snapandlog.com or privacy@snapandlog.com, anything you say about your health in your message goes through Cloudflare, which forwards it, to my mailbox at Google (Gmail). I keep a message for up to a year after the last message, then delete it. No health detail from it is copied anywhere else. How to reach them: Cloudflare, https://www.cloudflare.com/privacypolicy/, privacyquestions@cloudflare.com; Google, https://policies.google.com/privacy.

I do not sell your health data.

## Whether others collect it across websites

No one collects your health data through Snap and Log to follow you across other websites or apps. Anthropic, Microsoft, Cloudflare, Resend and Google get it only as this page says, to provide the app. Cloudflare also adds a script to the app's page that measures how fast pages load and counts visits. Cloudflare says the script "does not use any client-side state, such as cookies or localStorage", and that it does not "fingerprint" individuals by their internet address, user agent or other data "for the purpose of displaying analytics".

## Your rights, and how to use them

You have these rights wherever you live.

- **See your data, and who it was shared with.** Settings on the website or in the iPhone app, "Download my data" and "Download my photos" (which the app allows up to 3 times in a UTC day; "Download my data" is not limited), give you the health data the app keeps about you, except, for each AI request, the times it began and failed, the most it could have cost and whether the AI's report of its use could be read; write to me for those. An account that signs in only with Apple cannot be used on the website: download its data in the iPhone app. This page lists everyone it is shared with, and how to reach them.
- **Review and change it.** Change your meals, weigh-ins, special dates, goals, plan answers and sizes in the app at any time, and the numbers of a packaged food you saved. To change anything the app does not let you change, write to me.
- **Delete it.** Delete any meal, weigh-in, size, special date or recent food lookup in the app, or your whole account in Settings on the website, "Delete my account" (or in Settings in the iPhone app: an account with a password confirms with it, and one with no password by signing in again with Apple, or with Google if it has no Apple account linked). It is removed from the database at once. You can set your protein goal back to the default, and remove your goal weight or goal date by saving the plan without them; turning the plan off removes the day you started it. Your calorie goal, your other plan answers (sex, birth year, height, activity level and pace), saved packaged foods, serving-size guesses, your reports of food labels, records of AI use and when you last saved a meal or a weight cannot be deleted one at a time in the app yet: they go with your account, or write to me to have them deleted sooner. A feedback message is stored with your name for up to 90 days after you send it, and the app then deletes it; I may delete one sooner, it goes with your account, and you can write to me to have it deleted sooner. Copies made before a deletion still hold the data: the daily backups for up to about 120 days, Azure's hourly copies for up to 30 days (up to about 30 days more if I ever put one back, which I do only as a last resort; the privacy policy says why), and the copies on my computer, and my AI coding tool's records, until they are replaced or deleted. A deleted meal photo can be recovered from Azure's storage for 30 days. A browser you used the app in may keep meal photos in its cache for up to a year. Deleting your account asks the browser you do it in to clear them. It also asks any other browser still signed in to the account, but only if that browser opens or uses the app again, and, once its sign-in there has run out, only within 395 days of the app marking that browser as signed in (the privacy policy says when). Some browsers do not do what is asked, and a browser that never opens or uses the app again is never asked. Clearing a browser's cache yourself is the sure way. The iPhone app keeps the meal photos it has shown, including those of meals you deleted, until you sign out there, delete the account there, or sign in again, or, once the account is deleted on the website or on another phone, until it next reaches the app's server and finds the sign-in ended, or the app is deleted. Lines in the app's log that carry your account number, such as one with the time of each AI request, stay for about 3 days (longer in Azure's hourly copies). Your account number and the time you deleted your account, and nothing else, stay for about 120 days in a list kept beside the daily backups, so that your account can be deleted again from any backup I put back. Numbers another person took from a label you saved, by correcting them or logging a meal with them, stay in their account. Anthropic keeps what the app sent it for up to 30 days (2 years if its safety systems flag it), and does not delete single items the app sent on request; it keeps what my AI coding tool read for 30 days (2 years if flagged).
- **Stop the collection and sharing.** The app sends nothing you type or photograph to Anthropic unless you ask the AI for something, and you can log without the AI (by barcode, by typing the numbers, or by logging a past meal again). Scanning a packaged food that has no serving size sends that product's name, brand and calories, as the table says. A food label you saved stays shown to others until you delete your account, or write to me to remove it. Deleting your account stops all collection.

**How to ask.** Downloads and deletion are in Settings, on the website, snapandlog.com, and in the iPhone app, while you are signed in. For anything else, write to privacy@snapandlog.com. To show that the account is yours, I may ask you to send a short message from Settings, "Send feedback", while signed in. A request is free. I answer within 45 days. If I need longer, I will tell you why within those 45 days, and answer within 45 more.

**How to appeal.** If I turn down a request, you can appeal by writing to the same address with "Appeal" in the subject. I will answer in writing within 45 days, with my reasons. If I turn down your appeal, I will tell you how to complain to your state's Attorney General.

## Changes to this policy

When I change this policy, I will change its effective date, and the current policy is always on this page. For a change that matters to what data the app collects, how it is used or who it is shared with, I will tell you before the change takes effect, in the app or by email to the address on your account if you gave one. Before the app collects a new kind of health data, or uses it for something new, I will tell you and ask for your agreement first.

## Contact

Joshua Michael Kindy, privacy@snapandlog.com.
