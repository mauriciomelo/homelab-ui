# Shared ingress authentication

Enable **Require authentication** in the App editor to protect the entire HTTPS host through the cluster's shared login. Existing Apps keep their current routing when the field is absent or disabled. The lock icon indicates requested configuration. Check the live route before relying on it.

```yaml
spec:
  ingress:
    port:
      name: http
    authentication:
      enabled: true
      exceptions:
        - method: POST
          path: /hooks/events
```

Omit `exceptions` to require login everywhere. Each entry skips interactive login for exactly one method and literal path on this host. **The app must authenticate those requests itself.** Use a separate token for a sender that cannot open a login page. Paths exclude patterns, query strings, empty segments and trailing slashes. The query string on an incoming request does not participate in routing. Up to 32 unique pairs are allowed.

### Cluster setup

1. Configure Traefik's Kubernetes Ingress and CRD providers, the `traefik` class and a TLS-enabled `websecure` entry point. Provide a shared ForwardAuth middleware with a working login redirect and callback for the app hosts. Keep the identity provider and its callback outside the gate. Configure access policy at the login service. All users it admits can reach the app.
2. The controller references `tesselar-system-shared-login@kubernetescrd` by default. To override it, set `data.authMiddleware` on the `tesselar-system-config` ConfigMap in `tesselar-system`. Use a fully qualified middleware name. The controller reads this when reconciling an App. Changing the ConfigMap alone does not trigger a rollout.
3. For exceptions, install `traefik.io/v1alpha1` IngressRoute support and grant the controller access in the App namespace. For example, after checking the service account name and namespace in [the example role binding](shared-login-rbac.yaml), run `kubectl apply -n <app-namespace> -f docs/shared-login-rbac.yaml`. Keep permissions until any exceptions are removed.
4. Update the controller and check `kubectl explain app.spec.ingress.authentication` before saving protected Apps. Older controllers and schemas may drop this setting. Restrict direct Service access and any alternative routes separately.

The controller sets HTTPS and shared login on the primary Ingress at priority 100. It maintains one App-owned IngressRoute at priority 200 for all exceptions, replacing its rules on edits and deleting it on removal. Disabling authentication removes all exceptions and restores the normal Ingress. Check that the App's observed generation catches up, the signed-out host redirects to login, and other methods and neighboring paths stay protected. If reconciliation fails, verify the existing rules before retrying. Previously applied exceptions may remain active until a successful update.
