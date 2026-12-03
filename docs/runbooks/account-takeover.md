# Suspected account takeover

1. Confirm the affected account through the approved identity-verification
   process; do not disclose account details in an unrestricted channel.
2. Revoke that user's refresh-token families and increment their token
   version using the established account-security workflow. Confirm active
   dashboard sockets are disconnected and the user cannot refresh.
3. Review authentication and append-only audit events using correlation IDs.
   Preserve relevant evidence; do not export raw tokens, cookies, or personal
   data into the incident ticket.
4. Restore the user's access only after the campus identity provider is
   secured and the user has completed the approved recovery process.
5. Assess changes made by the account, including organizer/admin actions, and
   reverse unauthorized changes through audited application workflows.
6. Notify privacy/legal and the user through the approved channel if required.
