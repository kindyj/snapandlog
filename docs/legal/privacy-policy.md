# Snap and Log privacy policy

Effective date: December 24, 2026

## Who runs Snap and Log

Snap and Log (snapandlog.com) is run by one person, Joshua Michael Kindy. It is not a company. In this policy, "I" means me and "the app" means Snap and Log: the website and the iPhone app.

To ask anything about your data, write to privacy@snapandlog.com.

What the app keeps about your health, and your rights over it, is also set out on its own page, the [Consumer Health Data Privacy Policy](/health-data).

## The short version

- The app keeps what you put in it: your meals and their photos, your weigh-ins, the dates you mark, your goals and the answers behind them.
- To estimate a meal, the app sends its photo and what you type about it to Anthropic, the company that makes the Claude AI. It does not send your name.
- When I look into a fault, I may use an AI tool made by Anthropic that reads the app's data, under the terms of my own account with Anthropic (see "Me" below).
- The app runs on Microsoft Azure, and reaches you through Cloudflare.
- I do not sell your data, and the app shows no ads.
- You can download your data, and delete your account, from Settings on the website or in the iPhone app at any time. An account that signs in only with Apple works only in the iPhone app: you do both there. Deleting takes effect at once. Copies of the database still hold your data after that: the backups for up to about 120 days, and the copies on my own computer until newer ones replace them. Your meal photos are kept apart from the database, and can still be recovered for 30 days after they are deleted. Photos saved before 05:42 UTC on 8 December 2026 were kept in the database at first, so the backups made before they were taken out of it hold them too.

## What the app keeps, and why

### Your account

- The name you sign in with. It does not have to be your real name, and you can change it in Settings. If you sign up with Apple and leave the name empty, the app makes one for you: "Member" and a random number, such as "Member 4821".
- Your password, kept only as a one-way hash (scrypt), never as the password itself.
- If you sign in with Google: Google's number for your Google account, or a code made from that number that stands in for it, and when you linked it. The app does not keep your Google email address. Google email addresses the app kept before it stopped keeping them are taken out of the database when that change goes live, so the daily backups, Azure's hourly copies and my own copies made before then hold them until those copies age out or are replaced (see "How long things are kept" below). Google also sends your name. The app shows it only as a suggestion while you pick your account name (if you keep it, it becomes your account name), and deletes it once you have finished signing up, or after about 15 minutes if you do not finish. A copy of the database made in those minutes still holds it, and Azure makes one every hour (see "Microsoft (Azure)" below).
- If you sign in with Apple, which only the iPhone app offers: Apple's number for your Apple account, the email address Apple gives the app, and when you linked it. The app can also keep a token Apple gives it for your sign-in, which it uses only to tell Apple when your account is deleted. If you chose to hide your email address from the app, that is an address Apple made to forward email to you, not your own. If you sign up with Apple and Apple gives the app your first name, the app uses it only as the suggested account name, and deletes it as it does Google's name above.
- An email address, if you give one, and when you confirmed it. It is optional. The app uses it only to send you a link to confirm it, a link to reset your password when you ask for one, a note if someone tries to add it to another account, and, if you have AI uses a day for helping test the app, one note 7 days before they would end.
- When the account was made.
- Your consents to the collection of your health data: when you first ticked its box, and each time you agreed to a new wording of it, with the time and which wording you agreed to. Every one is kept while your account exists, not only the latest (see the Consumer Health Data Privacy Policy).
- Whether the account was made without an invite code. Such an account can use the AI only once it has a confirmed email address or a linked Google or Apple account, unless it is the account of a person who runs the app.
- The date of your last photo download and how many you started that day, so the app can stop at 3 a day. It holds a date and a number. The row stays until your next photo download on a later day replaces it, or until you delete your account. The "Download my data" file is not counted or limited.
- The date you last tried to change your account name in Settings and how many of that day's tries counted, so the app can stop at 3 a day. A try counts once the new name meets the rules for a name (it must show something and be at most 30 characters) and, if your account has a password, the password is right; it counts even if the name is taken. A try refused before that does not count. It holds a date and a number. The row stays until a try that counts, on a later day, replaces it, or until you delete your account.
- If you came to the app from an ad: which ad, read from the link you followed (see "If you came from an ad" below).

Sign-up also asks you to tick a box saying you are 18 or older, and an account made before that box existed is asked once, with the consent. The app does not ask your age or birth date for it, and keeps nothing for it: an account is made only if the box is ticked.

Why: to sign you in, to keep your data apart from everyone else's, and to show that you agreed to the collection of your health data.

### What you log

- **Meals:** the day, the part of the day (breakfast, lunch, dinner or snack), the time you logged it, the meal's name, your note, and each food with its amount, weight, calories, protein, carbohydrate and fat.
- **Meal photos:** a small copy of each photo, 320 pixels on its long side. The full-size photo is never kept. A photo can show more than food, such as a face, a room or a receipt, so mind what is in the frame. The photos are kept in their own Azure storage, not in the database (see "Microsoft (Azure)" below).
- **Weigh-ins:** the day and your weight in pounds.
- **Goals:** your daily calorie goal and protein goal. If you use the calculated plan: your sex, birth year, height, activity level, how fast you want to lose weight, your goal weight and goal date, and the day you started the plan. If you turn the plan off, the app forgets the day you started it and keeps the other answers, so you can turn it back on. You can change all of these. You can set the protein goal back to its default, and remove your goal weight or goal date by saving the plan without them. The app cannot remove your calorie goal, sex, birth year, height, activity level or pace; they go when you delete your account. The app used to keep full birth dates; now it keeps only the year, and copies of the database made before that change hold the full date until they age out or are replaced.
- **Sizes:** a waist size and the weight it fitted at, and a shirt size and the weight it fitted at, if you enter them.
- **Special dates:** on the Weight screen, each date you add: the name you give it, the day, and whether it repeats every year. The name is whatever you type, so it can say something about your health, such as "surgery" or "doctor visit", and the app keeps it with the rest of your weight log.
- **Packaged foods you save,** each with the time you saved it: the numbers from a nutrition label you photographed or typed, and any fix you make to them; your corrections to the numbers a food database, or another person's label, gave; and the numbers a food database gave for a store's own barcode, if you told the app "Yes, that is what I have". For a correction or a kept answer, the app also records which food database (Open Food Facts or USDA) the numbers began as, if any, so it can credit that database. For a correction saved before the app began recording this, it is the app's best guess. If I stopped the app showing a label of yours to other people, it records when.
- **Serving-size guesses:** the AI's guess at a serving size for a packaged food you scanned that has none, with the time it guessed.
- **Recent food lookups:** on "Use up what's left", each food you looked up with the AI: the words you typed, the AI's answer (the foods, their calories, protein, carbohydrate and fat, and its note), when you last used it, and whether you ever logged a meal from it. Only your 30 newest are kept, whether you logged them or not; a 31st replaces the one you used longest ago.
- **Feedback** you send from Settings, with the time you sent it. Each message is stored with your name for up to 90 days. I may delete one sooner.
- **Reports** you make of a food label another person saved: which label, and when. Why: so that I can look at the label and stop the app showing it to others.

Why: to show you your day, your progress and your plan, and so you can log a meal again later. Feedback is used to fix and improve the app. Recent food lookups are kept so that looking up the same food again needs no new AI request.

### Records the app makes as you use it

- **AI use:** for each AI request made for you: the day; for most requests, the time it began, to the second; which AI model answered and how much it used (or that the AI's report of that could not be read); whether it was one of your free AI uses for the month, and for a free use, the most it could have cost, which is counted against the month's shared budget until what it did cost is known, the month ends, or I stop counting it after checking what the AI really cost (with the time it began, until then); and, for some requests that failed before the AI answered, the time they failed. These times can show when you eat. Why: to hold each person to a daily limit, to their free AI uses a month and to a limit on failed requests, and to know what the AI costs, including what the free uses cost all together each month, and to fix and improve the app.
- **When you last saved a meal or a weight,** to the second. Why: some people who help test the app are given AI uses a day, free, for as long as they save a meal or a weight at least once every 30 days; this is how the app knows, and how it chooses who is given them next (the account that has waited longest and saved something in the last 30 days).
- **If you are given those AI uses a day:** when and how they were given (when the app first opened to everyone, in turn, or by me by hand), whether you have closed the message about them, when the app emailed you that they were about to end, and when and why they ended (30 days with no meal or weight saved, or taken away by me). Why: to give them, to tell you about them once, and to say in Settings when they end or ended.
- **Sign-ins:** your browser, or the iPhone app, holds a sign-in code; the app keeps only a hash of it, the account it belongs to, and when it ends. Why: to keep you signed in, for up to 30 days. The iPhone app's sign-in is the same kind as a browser's, with the same 30-day life, and ends in the same ways.

### What the app does not keep

- **Your internet address.** Cloudflare passes it to the app with each request. The app uses it, in memory only, to slow down password guessing and to limit what one network can do: how many accounts it makes, emails it asks for and barcodes it looks up, how many sign-ins it has under way at once, and how many times it has a password checked or set in 15 minutes. A restart of the app forgets it. In the same way, the app holds in memory for up to a day the email addresses it has sent email to, to limit how many emails go to each.
- **Your location.** The app does not ask for it. A photo's file can record where it was taken; the iPhone app sends a new copy made from the photo's picture alone, which records nothing else.
- **The photos sent to the AI:** the larger copy of a meal photo (1568 pixels on its long side), and the photos of a nutrition label and of the front of a package. The app holds them in memory only while it asks the AI, and does not store them. Only the label's numbers are kept, once you have checked them.
- **An email address**, unless you give one, or sign in with Apple, which gives the app the address Apple gives it. Signing in with Google does not give the app your Google email address to keep.
- **Payment details.** The app takes no payments.

## Who else gets your data

### Anthropic (the Claude AI)

When you ask the AI to estimate a meal, read a nutrition label, or look up a food, the app sends Anthropic:

- the meal photo, or the photos of the label and the front of the package;
- what you typed: your description of the meal, the weight of the food if you entered it, or the name of the food.

One request is made without your asking. When you scan a packaged food that a food database knows but gives no serving size for, the app asks the AI to guess one. It sends only that product's name, brand and calories from the food database, and nothing that says who scanned it. The request is recorded in your AI use.

The app does not send your name, your account or anything else about you. A photo can still show something that identifies you.

Anthropic's own pages for business customers, read on 8 December 2026, say that it deletes what the app sends within 30 days; that it keeps it for up to 2 years if its safety systems flag it as breaking Anthropic's usage policy; that it does not delete single items on request; and that it does not use it to train its models unless the business has an agreement with Anthropic that says otherwise. I have no such agreement. Anthropic's privacy policy: https://www.anthropic.com/legal/privacy. Its privacy address: privacy@anthropic.com.

Separately, I may use an AI coding tool made by Anthropic that reads the app's data, under other terms; see "Me" below.

### Microsoft (Azure)

The app and its database run on Microsoft Azure, in its Central US region. Azure receives everything you send the app, and your internet address, which Cloudflare passes on.

The database is copied in two ways:

- **Daily backups.** Every day the app makes a backup of the database and stores it in a separate Azure storage account, in Azure's East US 2 region. Each is kept for 90 days, then can still be recovered for up to 30 more: about 120 days in all.
- **Azure's hourly copies.** Every hour, Azure itself copies all of the app's files, the database and the app's log among them. It keeps these copies for up to 30 days, in the same data centre as the app. Microsoft does not let this be turned off.

Beside the daily backups, in the same storage account, the app keeps a list of deleted accounts: for each account deleted, its account number and the time it was deleted, and nothing else, for about 120 days. It is there so that, if I ever have to put back a backup, the accounts deleted since can be deleted from it again (see "Deleting your data").

Meal photos are kept apart from the database, in their own Azure storage account, also in the Central US region. The database holds only a random name for each photo, with its size and a fingerprint that tells one photo from another. Photos saved before 05:42 UTC on 8 December 2026 were kept in the database at first, and are moved to that storage and then taken out of the database, so the daily backups, Azure's hourly copies and my own copies made before then hold them until those copies age out or are replaced. Apart from those, the photos are not in the daily backups or in Azure's hourly copies, and I keep no other copy of them. Browsers and the iPhone app keep their own copies of the photos they show (see "Cookies and storage on your device"). When a photo is deleted (by you, with its meal or your account, or by the limit on how much space an account's photos take), the app deletes it from that storage soon after, usually within minutes. Azure then keeps it for 30 days, in which I can recover it, and after that it is gone.

Microsoft's privacy page: https://go.microsoft.com/fwlink/?linkid=2126612.

### Cloudflare

Everything between your phone and the app passes through Cloudflare, which protects the site and provides its secure (https) connection. So Cloudflare handles everything you send and see, and your internet address.

Cloudflare also adds a small script to the app's page that measures how fast pages load and counts visits. Cloudflare says the script "does not use any client-side state, such as cookies or localStorage", and that it does not "fingerprint" individuals by their internet address, user agent or other data "for the purpose of displaying analytics". Cloudflare's privacy policy: https://www.cloudflare.com/privacypolicy/. Its privacy address: privacyquestions@cloudflare.com.

### Google, only if you sign in with Google

Your browser goes to Google to sign in; in the iPhone app, Google's own page opens in a window that shares Safari's cookies, so you may already be signed in to Google there. Google then sends the app details of your Google account (in the iPhone app, a signed note of who you are, which the app on your phone passes to its server without reading it). Those can include more than the app uses, such as the address of your profile picture. The app reads only two: Google's number for the account and your first name (or your full name if Google gives no first name). The website does not ask Google for your email address. The iPhone app may still ask for it, and Google then puts it in the signed note; the app's server does not read it or keep it. Google learns that you signed in to Snap and Log. It gets none of your meals, weights or photos.

### Apple, only if you sign in with Apple

In the iPhone app, Apple's own screen signs you in, and Apple gives the app a signed note of who you are, which the app passes to its server. It holds Apple's number for your Apple account, an email address (yours, or one Apple made to forward email to you, if you chose to hide yours), and whether Apple checked that address. The first time, Apple also gives the app your name; the app sends its server your first name only. The server keeps Apple's number for the account and the email address, and checks the note against Apple's public keys, which it fetches from Apple. It can also send Apple the one-time code that came with the note, to get the token it keeps for your sign-in; it sends Apple nothing else about you. When your account is deleted and the app has such a token, it asks Apple to cancel it, which ends your Apple account's link to Snap and Log. The app asks once, and your account is deleted whether or not Apple answers; you can also end that link yourself in your Apple Account's settings. Apple learns that you signed in to Snap and Log, and, when it is asked to cancel the token, that the link has ended. It gets none of your meals, weights or photos.

### Resend, only if you give an email address

The app sends its email through Resend, an email service run by Plus Five Five, Inc. For each email the app sends Resend your email address and the email itself: its words and its link. An email to confirm an address names no account; the page its link opens names the account the address was given to, to whoever opens the link. An email to reset a password names your account, and an email saying an address is already on an account names the account it is on; each goes only to an address confirmed on that account. If you have AI uses a day for helping test the app and a confirmed address, one email, 7 days or less before they would end, says so and gives the day and time they end. That is 30 days after you last saved a meal or a weight (or after they were given to you, if that is later), so the email shows when that was. It names no account and links only to the app. No email carries your meals, weight, goals or anything else you log. A reply to any of the app's emails comes to me. Resend's pages, read on 2026-12-06, say it keeps each email's content and records of its delivery for 30 days. Resend's privacy policy: https://resend.com/legal/privacy-policy. Its privacy address: support@resend.com.

### Email you send to support@ or privacy@

If you write to support@snapandlog.com or privacy@snapandlog.com, Cloudflare forwards your message to my mailbox at Google (Gmail), so both handle what you write. I keep a message for up to a year after the last message, then delete it. Only the problem itself may be copied anywhere else: a fault you report may become an issue in the app's issue tracker, which may be public, described in other words, with no name, address, account number or health detail from your message. Google's privacy policy: https://policies.google.com/privacy. Cloudflare's is under "Cloudflare" above.

### The domain name system, only if you give an email address

Before the app sends a link to an email address that is not confirmed yet, its server asks the internet's domain name system (DNS) whether the address's domain, the part after the @ (such as gmail.com), can receive email, so that a mistyped address is caught at once. It asks about the domain only, never the rest of the address, and the question does not say who asked. It goes to the DNS service the app's server uses and, through it, to the servers that answer for that domain. The app keeps nothing from the answer.

### Apple, if you use the iPhone app

The iPhone app is installed through Apple: from the App Store once it is published there, and before that, or for a test version, through Apple's TestFlight. The app itself sends what you put in it only to the app's own server, as the website does.

If you install a test version through TestFlight, Apple's page "TestFlight & Privacy" (read on 23 December 2026) says that Apple collects a test app's crash logs and usage information, and any feedback you send through TestFlight, and shares them with the app's maker (me), possibly with your name and email address, and that you cannot opt out of that. A screenshot you choose to send with that feedback can show what is on your screen. I use what TestFlight gives me to find and fix faults. Apple's page: https://www.apple.com/legal/privacy/data/en/test-flight/.

If you install the app from the App Store, Apple's page "App Store & Privacy" (read on 23 December 2026) says that an app's maker can see usage information from people who opt in, as totals for groups of people, which does not identify you personally: https://www.apple.com/legal/privacy/data/en/app-store/. Apple's page "App Analytics & Privacy" (read on 23 December 2026) says that you can choose not to share crash data and statistics about how you use apps with their makers, by turning off "Share With App Developers" in your phone's Settings, under Privacy & Security, then Analytics & Improvements: https://www.apple.com/legal/privacy/data/en/app-analytics/.

### Open Food Facts and USDA FoodData Central

When you scan a barcode the app does not already know, the app's server asks Open Food Facts, and then the U.S. Department of Agriculture's FoodData Central, about that barcode. When Open Food Facts knows a product but gives no serving size for it, the server may also ask FoodData Central for one, at that scan or a later one. It sends the barcode only, whether scanned or typed in, from the app's server, so they do not learn who asked. Nothing else you enter is sent to them. If you tap a product's source link, your own browser opens their site.

### Other people who use Snap and Log

If you save the numbers from a food label for a barcode, and no food database knows that barcode, the app can show those numbers (the product's name and brand, its nutrition numbers and its serving size) to another person who scans the same barcode, marked as not checked. Any fix you later make to those numbers is shown the same way. It never shows your name, or that they came from you. Anyone shown those numbers can report them, and I can then stop the app showing them to anyone else; they stay in your own account. The app cannot delete a saved label on its own yet, so otherwise it stays shown until you delete your account or write to me to remove it.

Never shown to anyone else: your corrections to the numbers a food database gave, a label saved for a store's own barcode, and a food database's numbers you kept with "Yes, that is what I have". Nothing else of yours is shown to another person who uses the app, except that sign-up, and changing a name in Settings, answer "That name is taken." to someone who picks the name you already have.

### Me

I run the app, so I can read its database and its backups, and can put back one of Azure's hourly copies (only as a last resort; see "Deleting your data"). I look at people's data only to run the app, to find and fix faults, to answer a request, or to stop abuse. I also use feedback and the records of AI use to improve the app. Only my own account has admin rights in the app. Its admin screens show me the feedback messages people send, with the sender's account name, and let me delete one. They also show how many accounts came from each ad, as counts with no names. Another shows the food labels people have reported: each label's barcode, name, brand and numbers, how many people reported it, and when it was last reported, but not who saved it or who reported it. One more shows the account name and number of each person given AI uses a day for helping test the app, with when they were given, when they end without a meal or weight saved, and whether the message and the email about them were seen or sent; the account name and number of each account waiting for them, in order, with when it began waiting (an account waits once it has saved a meal or a weight in the last 30 days and may use the AI); and the cost of all free AI uses that month together. It shows no email address, meal, photo or weight.

When I look at people's data for those reasons, I may use an AI coding tool, Claude Code, made by Anthropic, to read it from a copy of the database. What the tool reads can include anything in the database, and it goes to Anthropic as part of my conversation with the tool. That is under Anthropic's consumer terms for my own Claude account, not the business terms the app's own AI requests go under (see "Anthropic" above), and the account is set so that Anthropic does not use its conversations to train its models. Anthropic's page on Claude Code's use of data, read on 8 December 2026, says that for such an account it keeps that data for 30 days; its privacy center says it keeps what its safety systems flag for up to 2 years. The tool also keeps its record of each conversation on my computer.

Copies of the database are also kept on my own computer. Each time I put out a new version of the app, the deploy step downloads a copy and keeps the three newest, in a folder only my Windows account can open. I may also download a copy to find a fault, and delete it when I am done.

### Nobody else

I do not sell, rent or trade your data, and I do not share it with advertisers, data brokers, insurers or employers. I will give your data to the police or a court only when the law requires it.

## If you came from an ad

If you reach the app from a link with an ad's tag on it (the `utm_source`, `utm_campaign` and `utm_content` parts of the address), your browser keeps that tag in its storage, and the app uses it for up to 30 days. If you make an account in that time, the tag is saved on your account and removed from the browser. If you do not, the app stops using it after 30 days, but it stays in your browser's storage until you make an account or clear the browser's data for the site. It says which ad you came from, not who you are. It is in your data download, goes when you delete your account, and is not sent to anyone outside the app.

## Cookies and storage on your device

The website sets these cookies and storage in your browser:

| Name | What it is | How long |
| --- | --- | --- |
| `__Host-sid` | Keeps you signed in | 30 days, or until you sign out. If your sign-in is ended from another device, the app removes this cookie the next time this browser opens or uses the app |
| `__Host-was-in` | A mark that this browser has been signed in. It lets the app tell, after your sign-in ran out, that it should ask the browser to empty its cache (see below). It holds only the number 1 and nothing about you, and it does not sign you in | 395 days from when the app sets it. The app sets it when you sign in, and whenever the app is used in a signed-in browser that does not have it. It goes sooner when you sign out, or when the app asks this browser to empty its cache because your sign-in there ended |
| `sid` | The sign-in cookie's old name, used until 1 December 2026. The app no longer sets it here, and no longer signs anyone in with it | Removed the next time you sign in or out in that browser, or 60 days after it was set |
| `__Host-oauth` | Only while you sign in with Google, link a Google account, or confirm with Google that you want your account deleted | 10 minutes |
| `__Host-signup` | Only while you finish signing up with Google | 15 minutes |
| `adTag` (browser storage) | The ad you came from, if any | Used for up to 30 days. Kept until you make an account or clear the browser's data for the site |
| `weightUnit` (browser storage) | The unit you last chose for weighing food | Until you clear it |
| `appearance` (browser storage) | Whether you chose the dark or the light look in Settings | Until you clear it |

None of these is used to show you ads or to follow you to other sites. `adTag` only records which ad brought you to the app. Cloudflare's script is described above.

Your browser also keeps a copy of each meal photo the app shows it, in its cache, for up to a year, so the photo need not be fetched again. The app tells the browser not to keep any of your other data that it sends.

The iPhone app uses no cookies of its own. Signing in with Google there opens Google's page in a window that shares Safari's cookies and website data, so the cookies Google sets there are kept in Safari, as when you sign in to Google in Safari. On your phone the app keeps:

- its sign-in code, in the phone's Keychain, on that phone only: it is not synced to iCloud and does not move to another phone from a backup. Signing out in the app removes it at once and tells the server to end the sign-in; if the phone has no connection then, the server's record of it ends after its 30 days. Deleting the app does not end the sign-in, and may not remove the code from the phone, so sign out before you delete the app;
- the unit you last chose for weighing food, and whether you chose the dark or the light look, in the app's own settings, until you delete the app. They stay when another account signs in on that phone, and can go into the phone's backups;
- a file you download in Settings there ("Download my data" or "Download my photos"), in the app's temporary storage, until you save or share it from the app, make the same download again, sign out there or delete your account there, the app learns that your sign-in there has ended, or the app starts again after it was closed. The part that has arrived of a download under way is kept there too, and goes when the download is stopped or fails, or at any of those times if the app was closed first. iOS does not put either in an iCloud or computer backup, and may remove them sooner. A copy you save or share is out of the app's reach: delete it yourself when you no longer want it;
- a copy of each meal photo it shows, in the app's cache, so the photo need not be fetched again, including photos of meals you have since deleted. iOS does not put that cache in an iCloud or computer backup, and may empty it when the phone is short of space. The copies stay from one use of the app to the next while you stay signed in there. The app deletes them when you sign out there, when you delete your account there, when you sign in there (to the same account or another), and when it next reaches the app's server and learns that your sign-in there has ended, for example after "Sign out everywhere" or deleting your account on the website. Deleting the app deletes them too.

The app asks a browser to empty its cache for the site at these times:

- when you sign out, use "Sign out everywhere", or delete your account in that browser;
- when your sign-in in that browser was ended somewhere else, but only the next time that browser opens or uses the app, not when it was ended. This covers "Sign out everywhere" used on another device, your account deleted on another device, a new password set through a link the app emailed you (which signs the account out everywhere), and the sign-in being pushed out by newer ones (the app keeps the 50 newest sign-ins of each account). A browser that never opens or uses the app again is never asked.
- when your sign-in in that browser simply ran out after 30 days, the next time that browser opens or uses the app, if that is within 395 days of the app setting the `__Host-was-in` mark (above), which is what tells the app. A browser whose cookies you cleared, or that opens or uses the app only after those 395 days, is not asked. Nor is a browser that was signed in before this version of this policy was published on the site, if the app was not used in it again before its sign-in ran out.

Not every browser does what is asked:

- some do not do it at all, including older browsers and some versions of Firefox;
- some may still show photos in a tab that is already open, until it is reloaded.

On a phone or computer that someone else also uses, the sure way is to clear the browser's cached images and files yourself after you sign out.

## How long things are kept

| What | How long |
| --- | --- |
| Meals, weigh-ins, sizes and special dates | Until you delete them, or delete your account |
| Your account, goals and plan answers, and saved packaged foods | Until you delete your account |
| Your email address, and when you confirmed it | Until you change or remove it in Settings, or delete your account |
| A link the app emailed you (the app keeps only a one-way hash of it) | Until it is used, or runs out: 1 hour for a password reset, 24 hours to confirm an address. A change of address ends them all |
| What Resend was sent | 30 days (Resend's pages, above) |
| Email you send to support@ or privacy@ | Up to a year after the last message |
| Your linked Google account (Google's number for it, or the code that stands in for it) | Until you unlink it in Settings, which the app allows when your account also has a password or a linked Apple account, or delete your account |
| Your linked Apple account (Apple's number for it, its email address, and the token Apple gave for your sign-in) | Until you delete your account |
| Feedback messages, with your name | Up to 90 days after you send them: the app then deletes them. Sooner if I delete one, or if you delete your account |
| Your reports of other people's food labels | Until I remove the label, the person who saved it deletes their account, or you delete yours |
| Serving-size guesses | Until you save your own serving size for that product, or delete your account |
| Recent food lookups | Your 30 newest, until you remove one in the app, 30 newer ones replace it, or you delete your account |
| Records of your AI use | Until you delete your account |
| The date of your last photo download, and how many you started that day | Until your next photo download on a later day replaces it, or you delete your account |
| When you last saved a meal or a weight, and the record of AI uses a day given to you for helping test the app | Until you delete your account (the record stays after they end, so Settings can say when) |
| A sign-in | It ends after 30 days, or sooner: when you sign out, use "Sign out everywhere", set a new password through an emailed link, or delete your account, or when 50 newer sign-ins of your account push it out. The app removes an ended one the next time anyone signs in |
| A Google or Apple sign-up you did not finish | About 15 minutes |
| Meal photos | Until you delete the photo, its meal or your account, or the photo limit takes it off; then up to 30 more days in which it can still be recovered. A photo saved before 05:42 UTC on 8 December 2026 is also in the database backups made before it was taken out of the database, for up to about 120 days |
| Daily backups of the database | Each one for 90 days, then up to 30 more days in which it can still be recovered: about 120 days in all |
| Azure's hourly copies of the app's files, the database and the log among them | Up to 30 days, and up to about 30 days more if I ever put one back (see "Deleting your data") |
| Copies on my computer | The three newest from deploys; others until I finish with them. My AI coding tool's records of conversations in which it read the database, until the tool or I delete them |
| Meal photos in your browser's cache | Up to a year. The app asks the browser to clear them at the times listed under "Cookies and storage on your device", and some browsers do not. Clearing the cache yourself is the sure way |
| A file you downloaded in the iPhone app's Settings and have not saved or shared yet | Until you save or share it, make the same download again, sign out there or delete your account there, the app finds your sign-in there has ended, or the app starts again after it was closed (see "Cookies and storage on your device") |
| The part of a file whose download in the iPhone app was stopped or failed | Removed at once, or if the app was closed first, when it starts again |
| Meal photos in the iPhone app's cache on your phone | While you stay signed in there: until you sign out there, delete your account there, sign in there again, the app finds your sign-in there has ended, or you delete the app (see "Cookies and storage on your device"). iOS may also empty it when the phone is short of space |
| The app's log | About 3 days. Azure's hourly copies hold it longer (above) |
| The list of deleted accounts (each one's account number and the time it was deleted), beside the daily backups | About 120 days from the deletion. While an entry waits to be added to the list, usually for seconds, it is in the database, so a copy of the database made in that time holds it too. An account deleted again from a copy I put back is listed again, for about 120 days from then (see "Deleting your data") |
| What the app sent Anthropic | Up to 30 days, or 2 years if flagged (Anthropic's pages, under "Anthropic" above) |
| What my AI coding tool read and sent Anthropic | 30 days, or 2 years if flagged (Anthropic's pages, under "Me" above) |

The app's log records account numbers, never names: for example, which account made an AI request and what it cost, and when an account was deleted. Azure's hourly copies hold the log too.

## Deleting your data

- **A meal, a weigh-in, a size, a special date or a recent food lookup:** delete it in the app ("Remove" in the list of recent lookups on "Use up what's left"). It is removed from the database at once, and the space it took in the database file is overwritten. A meal's photo is deleted from its own storage soon after, and can be recovered for 30 days (see "Microsoft (Azure)").
- **Your whole account:** Settings on the website or in the iPhone app, "Delete my account". You confirm with your password, in either. An account with no password confirms by signing in again with its own Google or Apple account instead: on the website with Google (one that signs in only with Apple is deleted in the iPhone app), and in the iPhone app with Apple, or with Google if the account has no Apple account linked. Everything in the account is removed from the database at once, and the space it took in the database file is overwritten: meals and photos, weigh-ins, special dates, goals and plan answers, sizes, saved foods, serving-size guesses, recent food lookups, feedback, your reports of food labels, records of AI use, the record of any AI uses a day given to you, your email address and the links sent to it, your linked Google or Apple account and sign-ins, and the record of your consents. It cannot be undone. Your meal photos are not in the database file: the app deletes them from their own storage soon after, usually within minutes, and Azure keeps them for 30 days, in which I can recover them (see "Microsoft (Azure)").
- **Your email address:** Settings lets you remove it, with your password. It is removed from the database at once, and any link sent to it stops working.
- **Your linked Google account:** Settings lets you unlink it when your account also has a password or a linked Apple account. Google's number for the account, or the code that stands in for it, is then removed from the database.
- **Your linked Apple account:** the app cannot unlink it yet; it goes with your whole account. Stopping Snap and Log's use of your Apple account in Apple's own settings does not remove it from the app; write to me, or delete your account.
- **Your protein goal:** you can set it back to the default in the app.
- **Your goal weight and goal date:** save the plan without them. Turning the plan off removes the day you started it.
- **A feedback message:** the app deletes it 90 days after you sent it. You cannot delete one yourself in the app yet. To have one deleted sooner, write to me, or delete your whole account.
- **Anything else:** the app cannot yet delete your calorie goal, your other plan answers (sex, birth year, height, activity level and pace), saved packaged foods, serving-size guesses, your reports of food labels, records of AI use, when you last saved a meal or a weight, or the record of AI uses a day given to you, one at a time. They go with your whole account. To have any of them deleted without deleting your account, write to me.

While the database makes a change, it briefly writes the old contents to a working file beside it. That file is then deleted, but not overwritten.

Copies made before something is deleted, by you, by me or by the app, still hold it:

- the daily backups, for up to about 120 days;
- Azure's hourly copies, for up to 30 days, and up to about 30 days more if I ever put one back (see below);
- the copies on my computer, until newer ones replace them or I finish with them, and my AI coding tool's records of conversations in which it read the database, until the tool or I delete them;
- what my AI coding tool read and sent Anthropic, for 30 days (2 years if flagged);
- the meal photos themselves, in Azure's storage, for 30 days after they are deleted;
- the meal photos in the cache of a browser you used the app in, for up to a year. That browser may have cleared them when the app asked it to (see "Cookies and storage on your device"), or you may have cleared them yourself. A browser where you were still signed in when the account was deleted elsewhere is asked only if it opens or uses the app again.
- the meal photos in the iPhone app's cache on a phone where you are still signed in, including photos of meals you deleted, until you sign out there or sign in again; and, once the account is deleted on the website or on another phone, until the app next reaches the app's server there and finds the sign-in ended, or the app is deleted. Deleting the account in the app on that phone deletes them at once.

What else stays after you delete your account:

- for about 3 days (longer in Azure's hourly copies), lines in the app's log that carry your account number, such as one for each AI request (with its model, size, where the AI ran and cost) and one with the time you deleted your account;
- for about 120 days, your account number and the time you deleted your account, and nothing else, in the list of deleted accounts kept beside the daily backups, so that your account can be deleted again from any backup I put back;
- records that name nobody: one for each AI request, with its day, model, size, where the AI ran and whether it was a free use (one for each model that tried a request, when one declined it and another answered), but no account number; and how many accounts were made each day;
- numbers another person took from a label you saved, by correcting them or logging a meal with them, which stay in their account;
- what the app sent Anthropic, for up to 30 days (2 years if flagged). Anthropic does not delete single items the app sent on request;
- the emails Resend sent you, for 30 days;
- any email you sent to support@ or privacy@, until up to a year after the last message.

Account numbers are never given to anyone else. If I ever have to put back a copy of the database, from a daily backup or from one of Azure's hourly copies, I will first delete from it again every account deleted since that copy was made, before the app uses it. Each account deleted again this way goes on the list of deleted accounts again, with the time it was deleted again, and stays there for about 120 days from then.

I will put back one of Azure's hourly copies only as a last resort, when no daily backup can be used. To reach its database I first have to open the copy in a second, temporary app on Azure, and Azure keeps copies of that temporary app too: its own hourly copies, and the app itself for 30 days after I delete it. The deletions are not done again in those, so they can hold accounts deleted between the time of the hourly copy and the day I put it back, until about 30 days after I delete the temporary app.

## Your choices and rights

- **See and download your data:** Settings on the website or in the iPhone app, "Download my data", gives a file of your account and settings, your consents to the collection of your health data, your email address and when you confirmed it, your linked Google or Apple account (when you linked it, and for an Apple account its email address), meals and foods, weigh-ins, special dates, saved foods, the AI's serving-size guesses, your recent food lookups, your AI use (with which requests were free uses), when you last saved a meal or a weight, the record of any AI uses a day given to you, your feedback messages that have not been deleted yet, and your reports of food labels. "Download my photos" gives your meal photos, up to 3 times in a UTC day (the count restarts at midnight UTC), because each one sends a lot of data; if you reach it, the app says when you can download again. The file leaves out your password's hash, the records that keep you signed in, Google's or Apple's number for your account, and the token Apple gave for your sign-in, which are there to keep your account safe. It also leaves out the date and count of your photo downloads and of your tries at a new account name, which only exist to apply the daily limits. It also leaves out the times your AI requests began and failed, and for each one the most it could have cost and whether the AI's report of its use could be read; the links the app has emailed you that are still waiting to be used; and where each photo is stored, with its size and fingerprint. Write to me for any of these.
- **Correct it:** change your account name, meals, weigh-ins, special dates, goals, plan answers, sizes and email address in the app, and the numbers of a packaged food you saved.
- **Delete it:** see above.
- **Use the app without the AI:** you can log by barcode, by typing the numbers, or by logging a past meal again. The app sends nothing you type or photograph to Anthropic unless you ask the AI for something. The one request made without your asking is the serving-size guess for a scanned product, described under "Anthropic" above.
- **Ask me anything else:** write to privacy@snapandlog.com. I answer within 45 days.

The iPhone app can sign you out, sign you out everywhere, download your data and your photos, link a Google account to yours and unlink it, and delete your account: an account with a password confirms with it, and one with no password by signing in again with Apple, or with Google if it has no Apple account linked. An account that signs in only with Apple cannot be used on the website: write to me to sign it out everywhere.

You have these rights wherever you live. The [Consumer Health Data Privacy Policy](/health-data) says how to make a request about your health data, and how to appeal if I turn one down.

## How your data is protected

- The app tells browsers to reach it only by its secure (https) address.
- The app's server answers only requests that come through Cloudflare's network. Its management site, which can reach the database file, is behind a Microsoft sign-in.
- Passwords are kept only as hashes, and repeated wrong passwords are slowed down.
- The sign-in cookie is sent only over https and cannot be read by scripts on the page.
- The daily backups, and the list of deleted accounts, are kept in a separate storage account. The app can add a backup or an entry to the list there but cannot read, change or delete one. Azure's hourly copies are kept by Azure, beside the app.
- Meal photos are kept in their own storage account, which is reached only by Azure sign-in and has no password or key that could be copied.
- What you delete is overwritten in the database file itself. "Deleting your data" says which copies still hold it.

The app does not add its own encryption to what it stores. Anyone who got a copy of the database, of a backup or of the meal photos could read it. No system is perfectly safe.

## If your data gets out

If I learn that someone got your data without your permission, I will tell you within 60 days of finding out, in the app and by email if I have your email address. I will also tell the authorities the law requires me to tell.

## Children

Snap and Log is for adults. You must be 18 or older to use it. If I learn that an account belongs to someone under 18, I delete it and its data.

## Where your data is

Snap and Log is run from the United States. The app, its database and its backups are there. If you use it from another country, your data goes to the United States. Cloudflare usually carries it through one of its data centres near you, and Cloudflare and Anthropic may handle it in other countries too.

## Changes to this policy

When I change this policy, I will change the effective date above, and the current policy is always on this page. For a change that matters to what data the app collects, how it is used or who it is shared with, I will tell you before the change takes effect, in the app or by email to the address on your account if you gave one. Before the app collects a new kind of health data, or uses it for something new, I will ask you first.

## Contact

Joshua Michael Kindy, privacy@snapandlog.com.
