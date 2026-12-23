/**
 * Domains under which anyone can have a name of their own (alice.github.io, bob.github.io): each name is a site apart,
 * and the domain itself is nobody's. One list for all who tell one site from another: what the Cofre fills and the
 * agent may open (server), the sites an agent is signed in to (desktop), and how a site's name is written (ui). Not
 * the whole public-suffix list: the ones a sign-in page, a shop or a small server is likely to be on.
 */
export const SHARED_HOSTING = new Set(
  (
    'github.io gitlab.io atlassian.net myshopify.com wordpress.com blogspot.com notion.site vercel.app netlify.app pages.dev workers.dev ' +
    'web.app firebaseapp.com appspot.com run.app herokuapp.com azurewebsites.net cloudfront.net amazonaws.com zendesk.com wixsite.com ' +
    'webflow.io glitch.me repl.co replit.app replit.dev fly.dev onrender.com railway.app deno.dev surge.sh ngrok.io ngrok.app ' +
    'ngrok-free.app trycloudflare.com r2.dev hf.space supabase.co substack.com tumblr.com sharepoint.com'
  ).split(' '),
)
