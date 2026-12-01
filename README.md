# House Hunt

A phone-friendly app for shortlisting a rental house. For each house it tracks rent, maintenance and deposit; size (BHK, sq ft, floor); parking, gated community and furnishing; the owner or broker contact; photos; location; and distance and commute time to the office.

- `public/index.html` is the app: Houses, Compare and Settings tabs, installable on your phone.
- `api/data.js` handles houses and settings, `api/photo.js` handles photos, and `api/resolve.js` reads locations from Google Maps links.
- Data lives in Upstash Redis under keys starting with `hh:`, so it can share the database you set up for Venue Desk.

Anyone with the link can view. Making changes needs the edit PIN (`EDIT_PIN`).

## Deploy (about 10 minutes)

1. **GitHub:** create a new private repo called `house-hunt` and push this folder:
   ```
   cd house-hunt
   git init && git add -A
   git config user.email "your-github-email@example.com"
   git commit -m "House Hunt"
   git branch -M main
   git remote add origin https://github.com/<your-username>/house-hunt.git
   git push -u origin main
   ```
2. **Vercel:** go to Add New → Project, import `house-hunt` and click Deploy, leaving every setting as it is.
3. **Storage:** in the new project, open Storage and choose **Connect Database**. Pick the Upstash Redis database you made for Venue Desk and connect it for all environments. Or create a new free one.
4. **PIN:** under Settings → Environment Variables, add `EDIT_PIN` with your PIN.
5. **Redeploy:** go to Deployments → ⋯ → Redeploy.
6. **Phone:** open the link and tap **Unlock**. Then go to **Settings**, paste the office's Google Maps link and save. Tap **Install** to add the app to your home screen.

## Notes

- Photos are resized on the phone (to 1280 px at most) before upload. Each house can have up to 12.
- Distance is the straight-line distance × 1.35, which approximates road distance. Walking time is estimated at 4.5 km/h until you enter the real number. For exact walking and bus/metro times, tap the route buttons on a house and type in the minutes Google Maps shows.
- Free plan headroom: live sync checks every 5 seconds while the app is open (about 720 checks an hour), and each photo is about 200 KB of the 256 MB free storage.
