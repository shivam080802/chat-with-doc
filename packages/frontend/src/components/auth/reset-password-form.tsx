'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { FormError } from '@/components/auth/form-error';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useResetPassword } from '@/features/auth/hooks';
import { resetPasswordSchema, type ResetPasswordValues } from '@/features/auth/schemas';
import { ApiError } from '@/lib/api';

function InvalidLink() {
  return (
    <div className="space-y-4 text-sm" role="alert">
      <p>This reset link is invalid or has expired.</p>
      <Button asChild className="w-full">
        <Link href="/forgot-password">Request a new link</Link>
      </Button>
    </div>
  );
}

export function ResetPasswordForm() {
  const router = useRouter();
  const reset = useResetPassword();
  // undefined = still reading the URL, null = no token in the link.
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<ResetPasswordValues>({ resolver: zodResolver(resetPasswordSchema) });

  // The token travels in the URL fragment (never sent to servers or Referer headers). Read it
  // once, then remove it from the address bar and history.
  useEffect(() => {
    const found = new URLSearchParams(window.location.hash.slice(1)).get('token');
    if (found) {
      setToken(found);
      window.history.replaceState(null, '', window.location.pathname);
    } else {
      // Strict mode runs this effect twice; the second run must not discard the first result.
      setToken((current) => current ?? null);
    }
  }, []);

  if (token === undefined) return null;
  if (token === null) return <InvalidLink />;
  if (reset.error instanceof ApiError && reset.error.code === 'INVALID_RESET_TOKEN') {
    return <InvalidLink />;
  }

  return (
    <form
      className="space-y-6"
      noValidate
      onSubmit={handleSubmit((values) =>
        reset.mutate(
          { token, password: values.password },
          {
            onSuccess: () => {
              toast.success('Password updated. Log in with your new password.');
              router.replace('/login');
            },
          },
        ),
      )}
    >
      <FieldGroup>
        <Field data-invalid={!!errors.password}>
          <FieldLabel htmlFor="password">New password</FieldLabel>
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            aria-invalid={!!errors.password}
            {...register('password')}
          />
          <FieldDescription>At least 8 characters.</FieldDescription>
          <FieldError errors={[errors.password]} />
        </Field>
        <Field data-invalid={!!errors.confirm}>
          <FieldLabel htmlFor="confirm">Confirm password</FieldLabel>
          <Input
            id="confirm"
            type="password"
            autoComplete="new-password"
            aria-invalid={!!errors.confirm}
            {...register('confirm')}
          />
          <FieldError errors={[errors.confirm]} />
        </Field>
      </FieldGroup>
      <FormError error={reset.error} />
      <Button type="submit" className="w-full" disabled={reset.isPending || reset.isSuccess}>
        {reset.isPending ? 'Updating…' : 'Update password'}
      </Button>
    </form>
  );
}
