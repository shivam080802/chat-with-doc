'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { FormError } from '@/components/auth/form-error';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useForgotPassword } from '@/features/auth/hooks';
import { forgotPasswordSchema, type ForgotPasswordValues } from '@/features/auth/schemas';

export function ForgotPasswordForm() {
  const forgot = useForgotPassword();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<ForgotPasswordValues>({ resolver: zodResolver(forgotPasswordSchema) });

  // Same message whether or not the account exists: the API never says.
  if (sentTo) {
    return (
      <div className="space-y-4 text-sm" role="status">
        <p>
          If an account exists for <strong className="font-medium">{sentTo}</strong>, we&apos;ve
          sent a link to reset your password. It expires shortly and works once.
        </p>
        <Button variant="outline" className="w-full" onClick={() => setSentTo(null)}>
          Use a different email
        </Button>
      </div>
    );
  }

  return (
    <form
      className="space-y-6"
      noValidate
      onSubmit={handleSubmit((values) =>
        forgot.mutate(values.email, { onSuccess: () => setSentTo(values.email.trim()) }),
      )}
    >
      <FieldGroup>
        <Field data-invalid={!!errors.email}>
          <FieldLabel htmlFor="email">Email</FieldLabel>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            aria-invalid={!!errors.email}
            {...register('email')}
          />
          <FieldDescription>The link is single-use and expires shortly.</FieldDescription>
          <FieldError errors={[errors.email]} />
        </Field>
      </FieldGroup>
      <FormError error={forgot.error} />
      <Button type="submit" className="w-full" disabled={forgot.isPending}>
        {forgot.isPending ? 'Sending…' : 'Send reset link'}
      </Button>
    </form>
  );
}
