'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { FormError } from '@/components/auth/form-error';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useSignup } from '@/features/auth/hooks';
import { signupSchema, type SignupValues } from '@/features/auth/schemas';

/** On success the session query is set and `GuestOnly` redirects. */
export function SignupForm() {
  const signup = useSignup();
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<SignupValues>({ resolver: zodResolver(signupSchema) });

  return (
    <form
      className="space-y-6"
      noValidate
      onSubmit={handleSubmit((values) => signup.mutate(values))}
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
          <FieldError errors={[errors.email]} />
        </Field>
        <Field data-invalid={!!errors.password}>
          <FieldLabel htmlFor="password">Password</FieldLabel>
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
      </FieldGroup>
      <FormError error={signup.error} />
      <Button type="submit" className="w-full" disabled={signup.isPending || signup.isSuccess}>
        {signup.isPending || signup.isSuccess ? 'Creating account…' : 'Create account'}
      </Button>
    </form>
  );
}
