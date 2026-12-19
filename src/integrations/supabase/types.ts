export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.15"
  }
  public: {
    Tables: {
      account_notification_events: {
        Row: {
          actor_user_id: string
          actor_username: string | null
          challenge_id: string | null
          community_relationship_id: string | null
          community_request_id: string | null
          created_at: string
          dedupe_key: string
          event_type: string
          id: string
          invitation_id: string | null
          read_at: string | null
          recipient_user_id: string
        }
        ComputedFields: never
        Insert: {
          actor_user_id: string
          actor_username?: string | null
          challenge_id?: string | null
          community_relationship_id?: string | null
          community_request_id?: string | null
          created_at?: string
          dedupe_key: string
          event_type: string
          id?: string
          invitation_id?: string | null
          read_at?: string | null
          recipient_user_id: string
        }
        Update: {
          actor_user_id?: string
          actor_username?: string | null
          challenge_id?: string | null
          community_relationship_id?: string | null
          community_request_id?: string | null
          created_at?: string
          dedupe_key?: string
          event_type?: string
          id?: string
          invitation_id?: string | null
          read_at?: string | null
          recipient_user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "account_notification_events_challenge_id_fkey"
            columns: ["challenge_id"]
            isOneToOne: false
            referencedRelation: "challenges"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "account_notification_events_community_relationship_id_fkey"
            columns: ["community_relationship_id"]
            isOneToOne: false
            referencedRelation: "community_relationships"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "account_notification_events_invitation_id_fkey"
            columns: ["invitation_id"]
            isOneToOne: false
            referencedRelation: "challenge_invitations"
            referencedColumns: ["id"]
          },
        ]
      }
      account_notification_preferences: {
        Row: {
          payments: boolean
          updated_at: string
          user_id: string
          week_penalties: boolean
        }
        ComputedFields: never
        Insert: {
          payments?: boolean
          updated_at?: string
          user_id: string
          week_penalties?: boolean
        }
        Update: {
          payments?: boolean
          updated_at?: string
          user_id?: string
          week_penalties?: boolean
        }
        Relationships: []
      }
      bulk_admins: {
        Row: {
          created_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_admins_user_profile_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_days: {
        Row: {
          bulk_profile_id: string
          created_at: string
          day: string
          id: string
          payload: NonNullable<Json>
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          bulk_profile_id: string
          created_at?: string
          day: string
          id?: string
          payload?: NonNullable<Json>
          updated_at?: string
        }
        Update: {
          bulk_profile_id?: string
          created_at?: string
          day?: string
          id?: string
          payload?: NonNullable<Json>
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_days_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_exercises: {
        Row: {
          active: boolean
          category: string
          created_at: string
          default_unilateral_mode: string
          equipment: string[]
          id: string
          is_bodyweight: boolean
          is_system: boolean
          min_experience: string
          movement_pattern: string
          name: string
          owner_id: string | null
          primary_muscle: string
          secondary_muscles: string[]
          slug: string
          supports_unilateral: boolean
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          category?: string
          created_at?: string
          default_unilateral_mode?: string
          equipment: string[]
          id?: string
          is_bodyweight?: boolean
          is_system?: boolean
          min_experience?: string
          movement_pattern: string
          name: string
          owner_id?: string | null
          primary_muscle: string
          secondary_muscles?: string[]
          slug: string
          supports_unilateral?: boolean
          updated_at?: string
        }
        Update: {
          active?: boolean
          category?: string
          created_at?: string
          default_unilateral_mode?: string
          equipment?: string[]
          id?: string
          is_bodyweight?: boolean
          is_system?: boolean
          min_experience?: string
          movement_pattern?: string
          name?: string
          owner_id?: string | null
          primary_muscle?: string
          secondary_muscles?: string[]
          slug?: string
          supports_unilateral?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      bulk_invitations: {
        Row: {
          accepted_at: string | null
          bulk_profile_id: string
          created_at: string
          created_by: string
          expires_at: string
          id: string
          invited_email: string
          revoked_at: string | null
          role: Database["public"]["Enums"]["bulk_role"]
          token_hash: string
        }
        ComputedFields: never
        Insert: {
          accepted_at?: string | null
          bulk_profile_id: string
          created_at?: string
          created_by: string
          expires_at: string
          id?: string
          invited_email: string
          revoked_at?: string | null
          role?: Database["public"]["Enums"]["bulk_role"]
          token_hash: string
        }
        Update: {
          accepted_at?: string | null
          bulk_profile_id?: string
          created_at?: string
          created_by?: string
          expires_at?: string
          id?: string
          invited_email?: string
          revoked_at?: string | null
          role?: Database["public"]["Enums"]["bulk_role"]
          token_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_invitations_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_meal_preset_ingredients: {
        Row: {
          id: string
          meal_preset_id: string
          name: string
          quantity: number
          sort_order: number
          unit: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          meal_preset_id: string
          name: string
          quantity: number
          sort_order: number
          unit: string
        }
        Update: {
          id?: string
          meal_preset_id?: string
          name?: string
          quantity?: number
          sort_order?: number
          unit?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_meal_preset_ingredients_meal_preset_id_fkey"
            columns: ["meal_preset_id"]
            isOneToOne: false
            referencedRelation: "bulk_meal_presets"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_meal_presets: {
        Row: {
          bulk_profile_id: string
          calories: number
          carbs_g: number
          created_at: string
          description: string | null
          fat_g: number
          id: string
          name: string
          protein_g: number
          show_in_quick_add: boolean
          sort_order: number
          source_key: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          bulk_profile_id: string
          calories: number
          carbs_g: number
          created_at?: string
          description?: string | null
          fat_g: number
          id?: string
          name: string
          protein_g: number
          show_in_quick_add?: boolean
          sort_order: number
          source_key?: string | null
          updated_at?: string
        }
        Update: {
          bulk_profile_id?: string
          calories?: number
          carbs_g?: number
          created_at?: string
          description?: string | null
          fat_g?: number
          id?: string
          name?: string
          protein_g?: number
          show_in_quick_add?: boolean
          sort_order?: number
          source_key?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_meal_presets_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_members: {
        Row: {
          bulk_profile_id: string
          created_at: string
          id: string
          invited_by: string | null
          role: Database["public"]["Enums"]["bulk_role"]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          bulk_profile_id: string
          created_at?: string
          id?: string
          invited_by?: string | null
          role?: Database["public"]["Enums"]["bulk_role"]
          updated_at?: string
          user_id: string
        }
        Update: {
          bulk_profile_id?: string
          created_at?: string
          id?: string
          invited_by?: string | null
          role?: Database["public"]["Enums"]["bulk_role"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_members_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bulk_members_user_profile_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_nutrition_days: {
        Row: {
          bulk_profile_id: string
          created_at: string
          id: string
          log_date: string
          target_calories: number | null
          target_carbs_g: number | null
          target_fat_g: number | null
          target_protein_g: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          bulk_profile_id: string
          created_at?: string
          id?: string
          log_date: string
          target_calories?: number | null
          target_carbs_g?: number | null
          target_fat_g?: number | null
          target_protein_g?: number | null
          updated_at?: string
        }
        Update: {
          bulk_profile_id?: string
          created_at?: string
          id?: string
          log_date?: string
          target_calories?: number | null
          target_carbs_g?: number | null
          target_fat_g?: number | null
          target_protein_g?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_nutrition_days_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_nutrition_entries: {
        Row: {
          calories: number
          carbs_g: number
          created_at: string
          fat_g: number
          id: string
          ingredient_snapshot: NonNullable<Json>
          meal_category: string | null
          name_snapshot: string
          note: string | null
          nutrition_day_id: string
          protein_g: number
          request_id: string
          sort_order: number
          source_meal_preset_id: string | null
          source_type: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          calories: number
          carbs_g: number
          created_at?: string
          fat_g: number
          id?: string
          ingredient_snapshot?: NonNullable<Json>
          meal_category?: string | null
          name_snapshot: string
          note?: string | null
          nutrition_day_id: string
          protein_g: number
          request_id: string
          sort_order: number
          source_meal_preset_id?: string | null
          source_type: string
          updated_at?: string
        }
        Update: {
          calories?: number
          carbs_g?: number
          created_at?: string
          fat_g?: number
          id?: string
          ingredient_snapshot?: NonNullable<Json>
          meal_category?: string | null
          name_snapshot?: string
          note?: string | null
          nutrition_day_id?: string
          protein_g?: number
          request_id?: string
          sort_order?: number
          source_meal_preset_id?: string | null
          source_type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_nutrition_entries_nutrition_day_id_fkey"
            columns: ["nutrition_day_id"]
            isOneToOne: false
            referencedRelation: "bulk_nutrition_days"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bulk_nutrition_entries_source_meal_preset_id_fkey"
            columns: ["source_meal_preset_id"]
            isOneToOne: false
            referencedRelation: "bulk_meal_presets"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_nutrition_target_history: {
        Row: {
          bulk_profile_id: string
          calories: number
          carbs_g: number
          effective_from: string
          fat_g: number
          protein_g: number
          recorded_at: string
          timezone: string | null
        }
        ComputedFields: never
        Insert: {
          bulk_profile_id: string
          calories: number
          carbs_g: number
          effective_from: string
          fat_g: number
          protein_g: number
          recorded_at?: string
          timezone?: string | null
        }
        Update: {
          bulk_profile_id?: string
          calories?: number
          carbs_g?: number
          effective_from?: string
          fat_g?: number
          protein_g?: number
          recorded_at?: string
          timezone?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bulk_nutrition_target_history_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_photos: {
        Row: {
          back_path: string | null
          bulk_profile_id: string
          created_at: string
          front_path: string | null
          id: string
          side_path: string | null
          taken_on: string
          updated_at: string
          weight: number | null
        }
        ComputedFields: never
        Insert: {
          back_path?: string | null
          bulk_profile_id: string
          created_at?: string
          front_path?: string | null
          id?: string
          side_path?: string | null
          taken_on: string
          updated_at?: string
          weight?: number | null
        }
        Update: {
          back_path?: string | null
          bulk_profile_id?: string
          created_at?: string
          front_path?: string | null
          id?: string
          side_path?: string | null
          taken_on?: string
          updated_at?: string
          weight?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "bulk_photos_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_profiles: {
        Row: {
          allow_editor: boolean
          created_at: string
          goal_status: string | null
          id: string
          name: string
          owner_id: string
        }
        ComputedFields: never
        Insert: {
          allow_editor?: boolean
          created_at?: string
          goal_status?: string | null
          id?: string
          name?: string
          owner_id: string
        }
        Update: {
          allow_editor?: boolean
          created_at?: string
          goal_status?: string | null
          id?: string
          name?: string
          owner_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_profiles_owner_profile_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_progress_photos: {
        Row: {
          bulk_profile_id: string
          created_at: string
          id: string
          log_date: string
          note: string | null
          storage_path: string
          updated_at: string
          view_type: string
        }
        ComputedFields: never
        Insert: {
          bulk_profile_id: string
          created_at?: string
          id?: string
          log_date: string
          note?: string | null
          storage_path: string
          updated_at?: string
          view_type?: string
        }
        Update: {
          bulk_profile_id?: string
          created_at?: string
          id?: string
          log_date?: string
          note?: string | null
          storage_path?: string
          updated_at?: string
          view_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_progress_photos_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_streak_goal_events: {
        Row: {
          bulk_profile_id: string
          calorie_target_kcal: number | null
          effective_at: string
          id: string
          recorded_at: string
          timezone: string | null
          weekly_workout_goal: number | null
        }
        ComputedFields: never
        Insert: {
          bulk_profile_id: string
          calorie_target_kcal?: number | null
          effective_at?: string
          id?: string
          recorded_at?: string
          timezone?: string | null
          weekly_workout_goal?: number | null
        }
        Update: {
          bulk_profile_id?: string
          calorie_target_kcal?: number | null
          effective_at?: string
          id?: string
          recorded_at?: string
          timezone?: string | null
          weekly_workout_goal?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "bulk_streak_goal_events_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_targets: {
        Row: {
          bulk_profile_id: string
          payload: NonNullable<Json>
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          bulk_profile_id: string
          payload?: NonNullable<Json>
          updated_at?: string
        }
        Update: {
          bulk_profile_id?: string
          payload?: NonNullable<Json>
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_targets_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: true
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_training_plan_days: {
        Row: {
          day_order: number
          id: string
          name: string
          plan_id: string
        }
        ComputedFields: never
        Insert: {
          day_order: number
          id?: string
          name: string
          plan_id: string
        }
        Update: {
          day_order?: number
          id?: string
          name?: string
          plan_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_training_plan_days_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "bulk_training_plans"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_training_plan_exercises: {
        Row: {
          exercise_id: string | null
          exercise_name: string
          exercise_order: number
          id: string
          intended_unilateral_mode: string
          notes: string | null
          plan_day_id: string
          rep_max: number
          rep_min: number
          sets: number
          source_system_exercise_id: string | null
        }
        ComputedFields: never
        Insert: {
          exercise_id?: string | null
          exercise_name: string
          exercise_order: number
          id?: string
          intended_unilateral_mode?: string
          notes?: string | null
          plan_day_id: string
          rep_max: number
          rep_min: number
          sets: number
          source_system_exercise_id?: string | null
        }
        Update: {
          exercise_id?: string | null
          exercise_name?: string
          exercise_order?: number
          id?: string
          intended_unilateral_mode?: string
          notes?: string | null
          plan_day_id?: string
          rep_max?: number
          rep_min?: number
          sets?: number
          source_system_exercise_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bulk_training_plan_exercises_exercise_id_fkey"
            columns: ["exercise_id"]
            isOneToOne: false
            referencedRelation: "bulk_exercises"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bulk_training_plan_exercises_plan_day_id_fkey"
            columns: ["plan_day_id"]
            isOneToOne: false
            referencedRelation: "bulk_training_plan_days"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bulk_training_plan_exercises_source_system_exercise_id_fkey"
            columns: ["source_system_exercise_id"]
            isOneToOne: false
            referencedRelation: "bulk_exercises"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_training_plan_template_days: {
        Row: {
          day_order: number
          id: string
          name: string
          template_id: string
        }
        ComputedFields: never
        Insert: {
          day_order: number
          id: string
          name: string
          template_id: string
        }
        Update: {
          day_order?: number
          id?: string
          name?: string
          template_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_training_plan_template_days_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "bulk_training_plan_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_training_plan_template_exercises: {
        Row: {
          exercise_id: string
          exercise_order: number
          id: string
          intended_unilateral_mode: string
          notes: string | null
          rep_max: number
          rep_min: number
          sets: number
          template_day_id: string
        }
        ComputedFields: never
        Insert: {
          exercise_id: string
          exercise_order: number
          id: string
          intended_unilateral_mode?: string
          notes?: string | null
          rep_max: number
          rep_min: number
          sets: number
          template_day_id: string
        }
        Update: {
          exercise_id?: string
          exercise_order?: number
          id?: string
          intended_unilateral_mode?: string
          notes?: string | null
          rep_max?: number
          rep_min?: number
          sets?: number
          template_day_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_training_plan_template_exercises_exercise_id_fkey"
            columns: ["exercise_id"]
            isOneToOne: false
            referencedRelation: "bulk_exercises"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bulk_training_plan_template_exercises_template_day_id_fkey"
            columns: ["template_day_id"]
            isOneToOne: false
            referencedRelation: "bulk_training_plan_template_days"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_training_plan_templates: {
        Row: {
          active: boolean
          created_at: string
          description: string
          experience_level: string
          id: string
          name: string
          required_equipment: string[]
          slug: string
          split_summary: string
          training_days_per_week: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          description: string
          experience_level: string
          id: string
          name: string
          required_equipment?: string[]
          slug: string
          split_summary: string
          training_days_per_week: number
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          description?: string
          experience_level?: string
          id?: string
          name?: string
          required_equipment?: string[]
          slug?: string
          split_summary?: string
          training_days_per_week?: number
          updated_at?: string
        }
        Relationships: []
      }
      bulk_training_plans: {
        Row: {
          active: boolean
          bulk_profile_id: string
          created_at: string
          description: string
          experience_level: string | null
          id: string
          name: string
          plan_type: string
          source_template_id: string | null
          training_days_per_week: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          bulk_profile_id: string
          created_at?: string
          description?: string
          experience_level?: string | null
          id?: string
          name: string
          plan_type: string
          source_template_id?: string | null
          training_days_per_week: number
          updated_at?: string
        }
        Update: {
          active?: boolean
          bulk_profile_id?: string
          created_at?: string
          description?: string
          experience_level?: string | null
          id?: string
          name?: string
          plan_type?: string
          source_template_id?: string | null
          training_days_per_week?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_training_plans_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bulk_training_plans_source_template_id_fkey"
            columns: ["source_template_id"]
            isOneToOne: false
            referencedRelation: "bulk_training_plan_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_training_session_exercises: {
        Row: {
          execution_mode: string
          exercise_name_snapshot: string
          exercise_order: number
          id: string
          is_bodyweight: boolean
          notes_snapshot: string | null
          session_id: string
          source_exercise_id: string | null
          source_plan_exercise_id: string | null
          target_rep_max: number
          target_rep_min: number
          target_sets: number
        }
        ComputedFields: never
        Insert: {
          execution_mode: string
          exercise_name_snapshot: string
          exercise_order: number
          id?: string
          is_bodyweight: boolean
          notes_snapshot?: string | null
          session_id: string
          source_exercise_id?: string | null
          source_plan_exercise_id?: string | null
          target_rep_max: number
          target_rep_min: number
          target_sets: number
        }
        Update: {
          execution_mode?: string
          exercise_name_snapshot?: string
          exercise_order?: number
          id?: string
          is_bodyweight?: boolean
          notes_snapshot?: string | null
          session_id?: string
          source_exercise_id?: string | null
          source_plan_exercise_id?: string | null
          target_rep_max?: number
          target_rep_min?: number
          target_sets?: number
        }
        Relationships: [
          {
            foreignKeyName: "bulk_training_session_exercises_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "bulk_training_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bulk_training_session_exercises_source_exercise_id_fkey"
            columns: ["source_exercise_id"]
            isOneToOne: false
            referencedRelation: "bulk_exercises"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bulk_training_session_exercises_source_plan_exercise_id_fkey"
            columns: ["source_plan_exercise_id"]
            isOneToOne: false
            referencedRelation: "bulk_training_plan_exercises"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_training_session_sets: {
        Row: {
          bilateral_reps: number | null
          bilateral_weight: number | null
          id: string
          is_complete: boolean
          is_extra: boolean
          left_reps: number | null
          left_weight: number | null
          right_reps: number | null
          right_weight: number | null
          rpe: number | null
          session_exercise_id: string
          set_order: number
          set_type: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          bilateral_reps?: number | null
          bilateral_weight?: number | null
          id?: string
          is_complete?: boolean
          is_extra?: boolean
          left_reps?: number | null
          left_weight?: number | null
          right_reps?: number | null
          right_weight?: number | null
          rpe?: number | null
          session_exercise_id: string
          set_order: number
          set_type?: string
          updated_at?: string
        }
        Update: {
          bilateral_reps?: number | null
          bilateral_weight?: number | null
          id?: string
          is_complete?: boolean
          is_extra?: boolean
          left_reps?: number | null
          left_weight?: number | null
          right_reps?: number | null
          right_weight?: number | null
          rpe?: number | null
          session_exercise_id?: string
          set_order?: number
          set_type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_training_session_sets_session_exercise_id_fkey"
            columns: ["session_exercise_id"]
            isOneToOne: false
            referencedRelation: "bulk_training_session_exercises"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_training_sessions: {
        Row: {
          bodyweight_kg: number | null
          bulk_profile_id: string
          completed_at: string | null
          created_at: string
          id: string
          plan_name_snapshot: string
          source_plan_day_id: string | null
          started_at: string
          status: string
          training_plan_id: string | null
          updated_at: string
          workout_date: string
          workout_day_name_snapshot: string
          workout_day_order_snapshot: number
        }
        ComputedFields: never
        Insert: {
          bodyweight_kg?: number | null
          bulk_profile_id: string
          completed_at?: string | null
          created_at?: string
          id?: string
          plan_name_snapshot: string
          source_plan_day_id?: string | null
          started_at?: string
          status?: string
          training_plan_id?: string | null
          updated_at?: string
          workout_date?: string
          workout_day_name_snapshot: string
          workout_day_order_snapshot: number
        }
        Update: {
          bodyweight_kg?: number | null
          bulk_profile_id?: string
          completed_at?: string | null
          created_at?: string
          id?: string
          plan_name_snapshot?: string
          source_plan_day_id?: string | null
          started_at?: string
          status?: string
          training_plan_id?: string | null
          updated_at?: string
          workout_date?: string
          workout_day_name_snapshot?: string
          workout_day_order_snapshot?: number
        }
        Relationships: [
          {
            foreignKeyName: "bulk_training_sessions_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bulk_training_sessions_source_plan_day_id_fkey"
            columns: ["source_plan_day_id"]
            isOneToOne: false
            referencedRelation: "bulk_training_plan_days"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bulk_training_sessions_training_plan_id_fkey"
            columns: ["training_plan_id"]
            isOneToOne: false
            referencedRelation: "bulk_training_plans"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_week_notes: {
        Row: {
          bulk_profile_id: string
          id: string
          note: string
          updated_at: string
          week_start: string
        }
        ComputedFields: never
        Insert: {
          bulk_profile_id: string
          id?: string
          note?: string
          updated_at?: string
          week_start: string
        }
        Update: {
          bulk_profile_id?: string
          id?: string
          note?: string
          updated_at?: string
          week_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_week_notes_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_weight_entries: {
        Row: {
          bulk_profile_id: string
          created_at: string
          id: string
          log_date: string
          note: string | null
          updated_at: string
          weight_kg: number
        }
        ComputedFields: never
        Insert: {
          bulk_profile_id: string
          created_at?: string
          id?: string
          log_date: string
          note?: string | null
          updated_at?: string
          weight_kg: number
        }
        Update: {
          bulk_profile_id?: string
          created_at?: string
          id?: string
          log_date?: string
          note?: string | null
          updated_at?: string
          weight_kg?: number
        }
        Relationships: [
          {
            foreignKeyName: "bulk_weight_entries_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      bulk_workouts: {
        Row: {
          bulk_profile_id: string
          created_at: string
          day: string
          id: string
          payload: NonNullable<Json>
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          bulk_profile_id: string
          created_at?: string
          day: string
          id?: string
          payload?: NonNullable<Json>
          updated_at?: string
        }
        Update: {
          bulk_profile_id?: string
          created_at?: string
          day?: string
          id?: string
          payload?: NonNullable<Json>
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bulk_workouts_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      challenge_activities: {
        Row: {
          activity_date: string
          activity_type: Database["public"]["Enums"]["activity_kind"]
          average_pace_seconds_per_km: number | null
          average_speed_kmh: number | null
          challenge_id: string
          created_at: string
          distance_km: number
          duration_seconds: number | null
          edited: boolean
          equivalent_km: number | null
          evidence_path: string
          external_activity_url: string | null
          extra_evidence_paths: string[]
          id: string
          is_qualified: boolean | null
          note: string | null
          qualifying_equivalent_km: number | null
          strava_activity_id: string | null
          strava_athlete_id: string | null
          updated_at: string
          user_id: string
          verification_source: string
        }
        ComputedFields: never
        Insert: {
          activity_date: string
          activity_type: Database["public"]["Enums"]["activity_kind"]
          average_pace_seconds_per_km?: never
          average_speed_kmh?: never
          challenge_id: string
          created_at?: string
          distance_km: number
          duration_seconds?: number | null
          edited?: boolean
          equivalent_km?: never
          evidence_path: string
          external_activity_url?: string | null
          extra_evidence_paths?: string[]
          id?: string
          is_qualified?: never
          note?: string | null
          qualifying_equivalent_km?: never
          strava_activity_id?: string | null
          strava_athlete_id?: string | null
          updated_at?: string
          user_id: string
          verification_source?: string
        }
        Update: {
          activity_date?: string
          activity_type?: Database["public"]["Enums"]["activity_kind"]
          average_pace_seconds_per_km?: never
          average_speed_kmh?: never
          challenge_id?: string
          created_at?: string
          distance_km?: number
          duration_seconds?: number | null
          edited?: boolean
          equivalent_km?: never
          evidence_path?: string
          external_activity_url?: string | null
          extra_evidence_paths?: string[]
          id?: string
          is_qualified?: never
          note?: string | null
          qualifying_equivalent_km?: never
          strava_activity_id?: string | null
          strava_athlete_id?: string | null
          updated_at?: string
          user_id?: string
          verification_source?: string
        }
        Relationships: [
          {
            foreignKeyName: "challenge_activities_challenge_id_fkey"
            columns: ["challenge_id"]
            isOneToOne: false
            referencedRelation: "challenges"
            referencedColumns: ["id"]
          },
        ]
      }
      challenge_activity_audit: {
        Row: {
          action: string
          activity_id: string
          challenge_id: string
          changed_at: string
          changed_by: string
          id: string
          old_activity_date: string | null
          old_activity_type: Database["public"]["Enums"]["activity_kind"] | null
          old_distance_km: number | null
          old_duration_seconds: number | null
        }
        ComputedFields: never
        Insert: {
          action: string
          activity_id: string
          challenge_id: string
          changed_at?: string
          changed_by: string
          id?: string
          old_activity_date?: string | null
          old_activity_type?:
            | Database["public"]["Enums"]["activity_kind"]
            | null
          old_distance_km?: number | null
          old_duration_seconds?: number | null
        }
        Update: {
          action?: string
          activity_id?: string
          challenge_id?: string
          changed_at?: string
          changed_by?: string
          id?: string
          old_activity_date?: string | null
          old_activity_type?:
            | Database["public"]["Enums"]["activity_kind"]
            | null
          old_distance_km?: number | null
          old_duration_seconds?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "challenge_activity_audit_challenge_id_fkey"
            columns: ["challenge_id"]
            isOneToOne: false
            referencedRelation: "challenges"
            referencedColumns: ["id"]
          },
        ]
      }
      challenge_evidence_cleanup: {
        Row: {
          activity_id: string
          attempts: number
          challenge_id: string
          completed_at: string | null
          created_at: string
          last_error: string | null
          lease_token: string | null
          lease_until: string | null
          next_attempt_at: string
          status: string
          storage_paths: string[]
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          activity_id: string
          attempts?: number
          challenge_id: string
          completed_at?: string | null
          created_at?: string
          last_error?: string | null
          lease_token?: string | null
          lease_until?: string | null
          next_attempt_at?: string
          status?: string
          storage_paths: string[]
          updated_at?: string
        }
        Update: {
          activity_id?: string
          attempts?: number
          challenge_id?: string
          completed_at?: string | null
          created_at?: string
          last_error?: string | null
          lease_token?: string | null
          lease_until?: string | null
          next_attempt_at?: string
          status?: string
          storage_paths?: string[]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "challenge_evidence_cleanup_activity_id_fkey"
            columns: ["activity_id"]
            isOneToOne: true
            referencedRelation: "challenge_activities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "challenge_evidence_cleanup_challenge_id_fkey"
            columns: ["challenge_id"]
            isOneToOne: false
            referencedRelation: "challenges"
            referencedColumns: ["id"]
          },
        ]
      }
      challenge_invitations: {
        Row: {
          accepted_at: string | null
          challenge_id: string
          created_at: string
          created_by: string
          expires_at: string
          id: string
          invited_email: string | null
          invited_user_id: string | null
          invited_username_snapshot: string | null
          revoked_at: string | null
          token_hash: string
        }
        ComputedFields: never
        Insert: {
          accepted_at?: string | null
          challenge_id: string
          created_at?: string
          created_by: string
          expires_at: string
          id?: string
          invited_email?: string | null
          invited_user_id?: string | null
          invited_username_snapshot?: string | null
          revoked_at?: string | null
          token_hash: string
        }
        Update: {
          accepted_at?: string | null
          challenge_id?: string
          created_at?: string
          created_by?: string
          expires_at?: string
          id?: string
          invited_email?: string | null
          invited_user_id?: string | null
          invited_username_snapshot?: string | null
          revoked_at?: string | null
          token_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "challenge_invitations_challenge_id_fkey"
            columns: ["challenge_id"]
            isOneToOne: false
            referencedRelation: "challenges"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "challenge_invitations_creator_profile_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "challenge_invitations_invited_user_id_fkey"
            columns: ["invited_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      challenge_members: {
        Row: {
          challenge_id: string
          id: string
          joined_at: string
          role: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          challenge_id: string
          id?: string
          joined_at?: string
          role?: string
          user_id: string
        }
        Update: {
          challenge_id?: string
          id?: string
          joined_at?: string
          role?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "challenge_members_challenge_id_fkey"
            columns: ["challenge_id"]
            isOneToOne: false
            referencedRelation: "challenges"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "challenge_members_user_profile_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      challenge_notification_events: {
        Row: {
          account_notification_id: string | null
          actor_id: string
          actor_membership_id: string | null
          attempts: number
          challenge_id: string
          created_at: string
          dedupe_key: string
          facts: NonNullable<Json>
          finished_at: string | null
          id: string
          kind: string
          last_error: string | null
          lease_token: string | null
          lease_until: string | null
          next_attempt_at: string
          opponent_membership_id: string | null
          provider_message_id: string | null
          recipient_user_id: string | null
          status: string
          subscription_ids: string[] | null
        }
        ComputedFields: never
        Insert: {
          account_notification_id?: string | null
          actor_id: string
          actor_membership_id?: string | null
          attempts?: number
          challenge_id: string
          created_at?: string
          dedupe_key: string
          facts: NonNullable<Json>
          finished_at?: string | null
          id?: string
          kind: string
          last_error?: string | null
          lease_token?: string | null
          lease_until?: string | null
          next_attempt_at?: string
          opponent_membership_id?: string | null
          provider_message_id?: string | null
          recipient_user_id?: string | null
          status?: string
          subscription_ids?: string[] | null
        }
        Update: {
          account_notification_id?: string | null
          actor_id?: string
          actor_membership_id?: string | null
          attempts?: number
          challenge_id?: string
          created_at?: string
          dedupe_key?: string
          facts?: NonNullable<Json>
          finished_at?: string | null
          id?: string
          kind?: string
          last_error?: string | null
          lease_token?: string | null
          lease_until?: string | null
          next_attempt_at?: string
          opponent_membership_id?: string | null
          provider_message_id?: string | null
          recipient_user_id?: string | null
          status?: string
          subscription_ids?: string[] | null
        }
        Relationships: [
          {
            foreignKeyName: "challenge_notification_events_account_notification_id_fkey"
            columns: ["account_notification_id"]
            isOneToOne: false
            referencedRelation: "account_notification_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "challenge_notification_events_challenge_id_fkey"
            columns: ["challenge_id"]
            isOneToOne: false
            referencedRelation: "challenges"
            referencedColumns: ["id"]
          },
        ]
      }
      challenge_payments: {
        Row: {
          amount_eur: number
          cancelled_at: string | null
          cancelled_reason: string | null
          challenge_id: string
          confirmed_at: string | null
          created_at: string
          id: string
          marked_paid_at: string | null
          payer_id: string
          payment_evidence_path: string | null
          recipient_id: string
          settled_by: string | null
          status: Database["public"]["Enums"]["payment_status"]
          week_id: string
        }
        ComputedFields: never
        Insert: {
          amount_eur: number
          cancelled_at?: string | null
          cancelled_reason?: string | null
          challenge_id: string
          confirmed_at?: string | null
          created_at?: string
          id?: string
          marked_paid_at?: string | null
          payer_id: string
          payment_evidence_path?: string | null
          recipient_id: string
          settled_by?: string | null
          status?: Database["public"]["Enums"]["payment_status"]
          week_id: string
        }
        Update: {
          amount_eur?: number
          cancelled_at?: string | null
          cancelled_reason?: string | null
          challenge_id?: string
          confirmed_at?: string | null
          created_at?: string
          id?: string
          marked_paid_at?: string | null
          payer_id?: string
          payment_evidence_path?: string | null
          recipient_id?: string
          settled_by?: string | null
          status?: Database["public"]["Enums"]["payment_status"]
          week_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "challenge_payments_challenge_id_fkey"
            columns: ["challenge_id"]
            isOneToOne: false
            referencedRelation: "challenges"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "challenge_payments_week_id_fkey"
            columns: ["week_id"]
            isOneToOne: true
            referencedRelation: "challenge_weeks"
            referencedColumns: ["id"]
          },
        ]
      }
      challenge_push_users: {
        Row: {
          enabled: boolean
          external_id: string
          registration_generation: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          enabled?: boolean
          external_id?: string
          registration_generation?: string
          user_id: string
        }
        Update: {
          enabled?: boolean
          external_id?: string
          registration_generation?: string
          user_id?: string
        }
        Relationships: []
      }
      challenge_travel_pauses: {
        Row: {
          challenge_id: string
          country: string
          created_at: string
          id: string
          updated_at: string
          user_id: string
          week_number: number
        }
        ComputedFields: never
        Insert: {
          challenge_id: string
          country: string
          created_at?: string
          id?: string
          updated_at?: string
          user_id: string
          week_number: number
        }
        Update: {
          challenge_id?: string
          country?: string
          created_at?: string
          id?: string
          updated_at?: string
          user_id?: string
          week_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "challenge_travel_pauses_challenge_id_fkey"
            columns: ["challenge_id"]
            isOneToOne: false
            referencedRelation: "challenges"
            referencedColumns: ["id"]
          },
        ]
      }
      challenge_week_adjustments: {
        Row: {
          challenge_id: string
          created_at: string
          evidence_path: string | null
          id: string
          kind: string
          note: string | null
          original_completed: boolean | null
          original_penalty_eur: number | null
          requested_by: string
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          user_id: string
          week_number: number
        }
        ComputedFields: never
        Insert: {
          challenge_id: string
          created_at?: string
          evidence_path?: string | null
          id?: string
          kind: string
          note?: string | null
          original_completed?: boolean | null
          original_penalty_eur?: number | null
          requested_by: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          user_id: string
          week_number: number
        }
        Update: {
          challenge_id?: string
          created_at?: string
          evidence_path?: string | null
          id?: string
          kind?: string
          note?: string | null
          original_completed?: boolean | null
          original_penalty_eur?: number | null
          requested_by?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          user_id?: string
          week_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "challenge_week_adjustments_challenge_id_fkey"
            columns: ["challenge_id"]
            isOneToOne: false
            referencedRelation: "challenges"
            referencedColumns: ["id"]
          },
        ]
      }
      challenge_week_targets: {
        Row: {
          challenge_id: string
          created_at: string
          id: string
          set_by: string
          target_km: number
          updated_at: string
          week_number: number
        }
        ComputedFields: never
        Insert: {
          challenge_id: string
          created_at?: string
          id?: string
          set_by: string
          target_km: number
          updated_at?: string
          week_number: number
        }
        Update: {
          challenge_id?: string
          created_at?: string
          id?: string
          set_by?: string
          target_km?: number
          updated_at?: string
          week_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "challenge_week_targets_challenge_id_fkey"
            columns: ["challenge_id"]
            isOneToOne: false
            referencedRelation: "challenges"
            referencedColumns: ["id"]
          },
        ]
      }
      challenge_weeks: {
        Row: {
          challenge_id: string
          completed: boolean
          corrected_at: string | null
          cycling_km: number
          equivalent_km: number
          excuse_reason: string | null
          finalized_at: string
          id: string
          pause_country: string | null
          paused: boolean
          penalty_band: string | null
          penalty_consequence: string | null
          penalty_eur: number
          penalty_mode: string | null
          running_km: number
          target_km: number
          user_id: string
          week_end: string
          week_number: number
          week_start: string
        }
        ComputedFields: never
        Insert: {
          challenge_id: string
          completed?: boolean
          corrected_at?: string | null
          cycling_km?: number
          equivalent_km?: number
          excuse_reason?: string | null
          finalized_at?: string
          id?: string
          pause_country?: string | null
          paused?: boolean
          penalty_band?: string | null
          penalty_consequence?: string | null
          penalty_eur?: number
          penalty_mode?: string | null
          running_km?: number
          target_km?: number
          user_id: string
          week_end: string
          week_number: number
          week_start: string
        }
        Update: {
          challenge_id?: string
          completed?: boolean
          corrected_at?: string | null
          cycling_km?: number
          equivalent_km?: number
          excuse_reason?: string | null
          finalized_at?: string
          id?: string
          pause_country?: string | null
          paused?: boolean
          penalty_band?: string | null
          penalty_consequence?: string | null
          penalty_eur?: number
          penalty_mode?: string | null
          running_km?: number
          target_km?: number
          user_id?: string
          week_end?: string
          week_number?: number
          week_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "challenge_weeks_challenge_id_fkey"
            columns: ["challenge_id"]
            isOneToOne: false
            referencedRelation: "challenges"
            referencedColumns: ["id"]
          },
        ]
      }
      challenges: {
        Row: {
          created_at: string
          created_by: string
          cycling_ratio: number
          duration_weeks: number
          id: string
          legacy_photo_owed: boolean
          max_members: number
          name: string
          penalty_high_custom: string | null
          penalty_high_eur: number
          penalty_low_custom: string | null
          penalty_low_eur: number
          penalty_medium_custom: string | null
          penalty_medium_eur: number
          penalty_mode: string
          rules_locked_at: string
          running_ratio: number
          start_date: string
          status: Database["public"]["Enums"]["challenge_status"]
          timezone: string
          travel_pause_enabled: boolean
          travel_pause_home_countries: string[]
          weekly_target_km: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by: string
          cycling_ratio?: number
          duration_weeks?: number
          id?: string
          legacy_photo_owed?: boolean
          max_members?: number
          name: string
          penalty_high_custom?: string | null
          penalty_high_eur?: number
          penalty_low_custom?: string | null
          penalty_low_eur?: number
          penalty_medium_custom?: string | null
          penalty_medium_eur?: number
          penalty_mode?: string
          rules_locked_at?: string
          running_ratio?: number
          start_date: string
          status?: Database["public"]["Enums"]["challenge_status"]
          timezone?: string
          travel_pause_enabled?: boolean
          travel_pause_home_countries?: string[]
          weekly_target_km?: number
        }
        Update: {
          created_at?: string
          created_by?: string
          cycling_ratio?: number
          duration_weeks?: number
          id?: string
          legacy_photo_owed?: boolean
          max_members?: number
          name?: string
          penalty_high_custom?: string | null
          penalty_high_eur?: number
          penalty_low_custom?: string | null
          penalty_low_eur?: number
          penalty_medium_custom?: string | null
          penalty_medium_eur?: number
          penalty_mode?: string
          rules_locked_at?: string
          running_ratio?: number
          start_date?: string
          status?: Database["public"]["Enums"]["challenge_status"]
          timezone?: string
          travel_pause_enabled?: boolean
          travel_pause_home_countries?: string[]
          weekly_target_km?: number
        }
        Relationships: []
      }
      community_blocks: {
        Row: {
          blocked_id: string
          blocker_id: string
          created_at: string
        }
        ComputedFields: never
        Insert: {
          blocked_id: string
          blocker_id: string
          created_at?: string
        }
        Update: {
          blocked_id?: string
          blocker_id?: string
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "community_blocks_blocked_id_fkey"
            columns: ["blocked_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "community_blocks_blocker_id_fkey"
            columns: ["blocker_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      community_relationships: {
        Row: {
          created_at: string
          id: string
          pair_high: string | null
          pair_low: string | null
          recipient_id: string
          request_id: string
          requester_id: string
          responded_at: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          pair_high?: never
          pair_low?: never
          recipient_id: string
          request_id: string
          requester_id: string
          responded_at?: string | null
          status: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          pair_high?: never
          pair_low?: never
          recipient_id?: string
          request_id?: string
          requester_id?: string
          responded_at?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "community_relationships_recipient_id_fkey"
            columns: ["recipient_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "community_relationships_requester_id_fkey"
            columns: ["requester_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      planned_activities: {
        Row: {
          activity_type: string
          bulk_profile_id: string
          challenge_activity_id: string | null
          created_at: string
          exercise_count_snapshot: number | null
          id: string
          note: string | null
          planned_date: string
          planned_distance_km: number | null
          planned_duration_seconds: number | null
          planned_time: string | null
          training_plan_day_id: string | null
          updated_at: string
          workout_name_snapshot: string | null
          workout_session_id: string | null
          workout_source_type: string | null
          workout_template_id: string | null
        }
        ComputedFields: never
        Insert: {
          activity_type: string
          bulk_profile_id: string
          challenge_activity_id?: string | null
          created_at?: string
          exercise_count_snapshot?: number | null
          id?: string
          note?: string | null
          planned_date: string
          planned_distance_km?: number | null
          planned_duration_seconds?: number | null
          planned_time?: string | null
          training_plan_day_id?: string | null
          updated_at?: string
          workout_name_snapshot?: string | null
          workout_session_id?: string | null
          workout_source_type?: string | null
          workout_template_id?: string | null
        }
        Update: {
          activity_type?: string
          bulk_profile_id?: string
          challenge_activity_id?: string | null
          created_at?: string
          exercise_count_snapshot?: number | null
          id?: string
          note?: string | null
          planned_date?: string
          planned_distance_km?: number | null
          planned_duration_seconds?: number | null
          planned_time?: string | null
          training_plan_day_id?: string | null
          updated_at?: string
          workout_name_snapshot?: string | null
          workout_session_id?: string | null
          workout_source_type?: string | null
          workout_template_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "planned_activities_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "planned_activities_challenge_activity_id_fkey"
            columns: ["challenge_activity_id"]
            isOneToOne: false
            referencedRelation: "challenge_activities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "planned_activities_training_plan_day_id_fkey"
            columns: ["training_plan_day_id"]
            isOneToOne: false
            referencedRelation: "bulk_training_plan_days"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "planned_activities_workout_session_id_fkey"
            columns: ["workout_session_id"]
            isOneToOne: false
            referencedRelation: "bulk_training_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "planned_activities_workout_template_id_fkey"
            columns: ["workout_template_id"]
            isOneToOne: false
            referencedRelation: "workout_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          account_onboarded_at: string | null
          avatar_url: string | null
          created_at: string
          display_name: string | null
          email: string | null
          goal_seen_at: string | null
          id: string
          updated_at: string
          username: string | null
        }
        ComputedFields: never
        Insert: {
          account_onboarded_at?: string | null
          avatar_url?: string | null
          created_at?: string
          display_name?: string | null
          email?: string | null
          goal_seen_at?: string | null
          id: string
          updated_at?: string
          username?: string | null
        }
        Update: {
          account_onboarded_at?: string | null
          avatar_url?: string | null
          created_at?: string
          display_name?: string | null
          email?: string | null
          goal_seen_at?: string | null
          id?: string
          updated_at?: string
          username?: string | null
        }
        Relationships: []
      }
      push_subscriptions: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          last_seen_at: string
          platform: string
          provider: string
          subscription_id: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          last_seen_at?: string
          platform?: string
          provider?: string
          subscription_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          last_seen_at?: string
          platform?: string
          provider?: string
          subscription_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      streak_week_run_legs: {
        Row: {
          challenge_end_instant: string
          challenge_id: string | null
          challenge_timezone: string
          challenge_week_end: string
          challenge_week_number: number
          challenge_week_start: string
          id: string
          settled_at: string | null
          settlement_state: Database["public"]["Enums"]["streak_leg_state"]
          source_challenge_id: string
          source_week_id: string | null
          target_km: number | null
          user_id: string
          week_start: string
        }
        ComputedFields: never
        Insert: {
          challenge_end_instant: string
          challenge_id?: string | null
          challenge_timezone: string
          challenge_week_end: string
          challenge_week_number: number
          challenge_week_start: string
          id?: string
          settled_at?: string | null
          settlement_state?: Database["public"]["Enums"]["streak_leg_state"]
          source_challenge_id: string
          source_week_id?: string | null
          target_km?: number | null
          user_id: string
          week_start: string
        }
        Update: {
          challenge_end_instant?: string
          challenge_id?: string | null
          challenge_timezone?: string
          challenge_week_end?: string
          challenge_week_number?: number
          challenge_week_start?: string
          id?: string
          settled_at?: string | null
          settlement_state?: Database["public"]["Enums"]["streak_leg_state"]
          source_challenge_id?: string
          source_week_id?: string | null
          target_km?: number | null
          user_id?: string
          week_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "streak_week_run_legs_challenge_id_fkey"
            columns: ["challenge_id"]
            isOneToOne: false
            referencedRelation: "challenges"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "streak_week_run_legs_user_id_week_start_fkey"
            columns: ["user_id", "week_start"]
            isOneToOne: false
            referencedRelation: "streak_weeks"
            referencedColumns: ["user_id", "week_start"]
          },
        ]
      }
      streak_weeks: {
        Row: {
          bulk_profile_id: string | null
          created_at: string
          eat_active: boolean
          eat_required_days: number | null
          eat_state: Database["public"]["Enums"]["streak_ring_state"]
          eat_target_kcal: number | null
          eat_tolerance_pct: number | null
          free_miss_used: boolean
          locked_at: string | null
          result: Database["public"]["Enums"]["streak_week_result"]
          run_active: boolean
          run_state: Database["public"]["Enums"]["streak_ring_state"]
          timezone: string
          train_active: boolean
          train_state: Database["public"]["Enums"]["streak_ring_state"]
          train_target_workouts: number | null
          updated_at: string
          user_id: string
          week_end: string
          week_start: string
        }
        ComputedFields: never
        Insert: {
          bulk_profile_id?: string | null
          created_at?: string
          eat_active?: boolean
          eat_required_days?: number | null
          eat_state?: Database["public"]["Enums"]["streak_ring_state"]
          eat_target_kcal?: number | null
          eat_tolerance_pct?: number | null
          free_miss_used?: boolean
          locked_at?: string | null
          result?: Database["public"]["Enums"]["streak_week_result"]
          run_active?: boolean
          run_state?: Database["public"]["Enums"]["streak_ring_state"]
          timezone: string
          train_active?: boolean
          train_state?: Database["public"]["Enums"]["streak_ring_state"]
          train_target_workouts?: number | null
          updated_at?: string
          user_id: string
          week_end: string
          week_start: string
        }
        Update: {
          bulk_profile_id?: string | null
          created_at?: string
          eat_active?: boolean
          eat_required_days?: number | null
          eat_state?: Database["public"]["Enums"]["streak_ring_state"]
          eat_target_kcal?: number | null
          eat_tolerance_pct?: number | null
          free_miss_used?: boolean
          locked_at?: string | null
          result?: Database["public"]["Enums"]["streak_week_result"]
          run_active?: boolean
          run_state?: Database["public"]["Enums"]["streak_ring_state"]
          timezone?: string
          train_active?: boolean
          train_state?: Database["public"]["Enums"]["streak_ring_state"]
          train_target_workouts?: number | null
          updated_at?: string
          user_id?: string
          week_end?: string
          week_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "streak_weeks_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      workout_template_exercises: {
        Row: {
          exercise_id: string | null
          exercise_name: string
          exercise_order: number
          id: string
          intended_unilateral_mode: string
          notes: string | null
          rep_max: number
          rep_min: number
          sets: number
          source_system_exercise_id: string | null
          workout_template_id: string
        }
        ComputedFields: never
        Insert: {
          exercise_id?: string | null
          exercise_name: string
          exercise_order: number
          id?: string
          intended_unilateral_mode?: string
          notes?: string | null
          rep_max: number
          rep_min: number
          sets: number
          source_system_exercise_id?: string | null
          workout_template_id: string
        }
        Update: {
          exercise_id?: string | null
          exercise_name?: string
          exercise_order?: number
          id?: string
          intended_unilateral_mode?: string
          notes?: string | null
          rep_max?: number
          rep_min?: number
          sets?: number
          source_system_exercise_id?: string | null
          workout_template_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workout_template_exercises_exercise_id_fkey"
            columns: ["exercise_id"]
            isOneToOne: false
            referencedRelation: "bulk_exercises"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "workout_template_exercises_source_system_exercise_id_fkey"
            columns: ["source_system_exercise_id"]
            isOneToOne: false
            referencedRelation: "bulk_exercises"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "workout_template_exercises_workout_template_id_fkey"
            columns: ["workout_template_id"]
            isOneToOne: false
            referencedRelation: "workout_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      workout_templates: {
        Row: {
          bulk_profile_id: string | null
          created_at: string
          description: string
          id: string
          is_system: boolean
          source_workout_template_id: string | null
          title: string
          updated_at: string
          visibility: string
        }
        ComputedFields: never
        Insert: {
          bulk_profile_id?: string | null
          created_at?: string
          description?: string
          id?: string
          is_system?: boolean
          source_workout_template_id?: string | null
          title: string
          updated_at?: string
          visibility?: string
        }
        Update: {
          bulk_profile_id?: string | null
          created_at?: string
          description?: string
          id?: string
          is_system?: boolean
          source_workout_template_id?: string | null
          title?: string
          updated_at?: string
          visibility?: string
        }
        Relationships: [
          {
            foreignKeyName: "workout_templates_bulk_profile_id_fkey"
            columns: ["bulk_profile_id"]
            isOneToOne: false
            referencedRelation: "bulk_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "workout_templates_source_workout_template_id_fkey"
            columns: ["source_workout_template_id"]
            isOneToOne: false
            referencedRelation: "workout_templates"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      accept_bulk_invitation: {
        Args: { _caller: string; _email: string; _token: string }
        Returns: string
      }
      accept_challenge_invitation: {
        Args: { _caller: string; _email: string; _token: string }
        Returns: string
      }
      accept_challenge_invitation_by_id: {
        Args: { _caller: string; _invitation: string }
        Returns: string
      }
      accept_community_friend_request: {
        Args: { _request_id: string; _user: string }
        Returns: undefined
      }
      account_notification_badge_v1: {
        Args: { _caller: string }
        Returns: Json
      }
      account_notification_page_v1: {
        Args: { _caller: string; _cursor?: Json; _page_size?: number }
        Returns: Json
      }
      activate_bulk_training_plan: {
        Args: { _plan_id: string }
        Returns: undefined
      }
      activate_my_bulk: { Args: Record<PropertyKey, never>; Returns: string }
      add_bulk_training_session_set: {
        Args: { _exercise: string; _session: string }
        Returns: string
      }
      apply_bulk_calorie_recommendation:
        | {
            Args: { _expected_current_calories: number; _new_calories: number }
            Returns: boolean
          }
        | {
            Args: {
              _expected_current_calories: number
              _new_calories: number
              _timezone: string
            }
            Returns: string
          }
      block_community_user: { Args: { _user: string }; Returns: undefined }
      bulk_nutrition_targets_for_day: {
        Args: { _log_date: string; _profile: string; _timezone: string }
        Returns: Json
      }
      cancel_challenge_week_exception: {
        Args: { _adjustment: string }
        Returns: boolean
      }
      cancel_community_friend_request: {
        Args: { _request_id: string; _user: string }
        Returns: undefined
      }
      cancel_pending_challenge: {
        Args: { _caller: string; _challenge: string }
        Returns: boolean
      }
      challenge_activity_summary: {
        Args: { _challenge: string; _end?: string; _start?: string }
        Returns: Json
      }
      challenge_today: { Args: { _c: string }; Returns: string }
      challenge_week_of: { Args: { _c: string; _d: string }; Returns: number }
      challenge_week_open: {
        Args: { _c: string; _d: string }
        Returns: boolean
      }
      claim_challenge_evidence_cleanup: {
        Args: { _challenge?: string; _limit?: number }
        Returns: {
          activity_id: string
          attempts: number
          challenge_id: string
          lease_token: string
          storage_paths: string[]
        }[]
      }
      claim_challenge_push_events: {
        Args: Record<PropertyKey, never>
        Returns: {
          account_notification_id: string | null
          actor_id: string
          actor_membership_id: string | null
          attempts: number
          challenge_id: string
          created_at: string
          dedupe_key: string
          facts: NonNullable<Json>
          finished_at: string | null
          id: string
          kind: string
          last_error: string | null
          lease_token: string | null
          lease_until: string | null
          next_attempt_at: string
          opponent_membership_id: string | null
          provider_message_id: string | null
          recipient_user_id: string | null
          status: string
          subscription_ids: string[] | null
        }[]
        SetofOptions: {
          from: "*"
          to: "challenge_notification_events"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      community_incoming_count: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      community_recognition_status: {
        Args: { _challenge: string; _code: string }
        Returns: Json
      }
      community_weekly_leaderboard: {
        Args: {
          _activity_type: string
          _after_distance?: number
          _after_user?: string
          _limit?: number
          _timezone: string
        }
        Returns: Json
      }
      complete_bulk_onboarding: {
        Args: {
          _available_equipment: string[]
          _calories: number
          _carbs: number
          _current_weight_kg: number
          _experience_level: string
          _fat: number
          _goal: string
          _protein: number
          _target_weekly_gain_kg: number
          _target_weight_kg: number
          _training_days_per_week: number
          _training_setup_preference: string
        }
        Returns: string
      }
      complete_goal_onboarding: {
        Args: {
          _available_equipment: string[]
          _calories: number
          _carbs: number
          _current_weight_kg: number
          _experience_level: string
          _fat: number
          _goal: string
          _protein: number
          _target_weekly_gain_kg: number
          _target_weight_kg: number
          _training_days_per_week: number
          _training_setup_preference: string
        }
        Returns: string
      }
      correct_completed_bulk_training_set: {
        Args: {
          _bilateral_reps: number
          _bilateral_weight: number
          _left_reps: number
          _left_weight: number
          _right_reps: number
          _right_weight: number
          _rpe: number
          _session: string
          _set: string
          _set_type: string
        }
        Returns: string
      }
      correct_completed_bulk_training_time: {
        Args: {
          _completed_at: string
          _session: string
          _started_at: string
          _timezone: string
          _workout_date: string
        }
        Returns: string
      }
      correct_legacy_bulk_workout_time: {
        Args: {
          _completed_at: string
          _day: string
          _started_at: string
          _timezone: string
          _workout_date: string
        }
        Returns: string
      }
      create_bulk_meal_preset: {
        Args: {
          _calories: number
          _carbs: number
          _description: string
          _fat: number
          _ingredients?: Json
          _name: string
          _protein: number
        }
        Returns: string
      }
      create_bulk_nutrition_entry:
        | {
            Args: {
              _calories: number
              _carbs: number
              _category?: string
              _fat: number
              _local_today: string
              _log_date: string
              _name: string
              _note?: string
              _protein: number
              _request_id: string
              _timezone?: string
            }
            Returns: string
          }
        | {
            Args: {
              _calories: number
              _carbs: number
              _fat: number
              _log_date: string
              _name: string
              _note?: string
              _protein: number
              _request_id: string
            }
            Returns: string
          }
      create_challenge_atomic: {
        Args: {
          _caller: string
          _duration_weeks: number
          _invited_username: string
          _name: string
          _penalty_high_custom: string
          _penalty_high_eur: number
          _penalty_low_custom: string
          _penalty_low_eur: number
          _penalty_medium_custom: string
          _penalty_medium_eur: number
          _penalty_mode: string
          _request_id: string
          _start_date: string
          _timezone: string
          _token_hash: string
          _travel_pause_enabled: boolean
          _travel_pause_home_countries: string[]
          _weekly_target_km: number
        }
        Returns: string
      }
      create_challenge_invitation: {
        Args: {
          _caller: string
          _challenge: string
          _invited_username: string
          _token_hash: string
        }
        Returns: string
      }
      create_empty_bulk_training_plan: {
        Args: { _name: string; _request_id?: string }
        Returns: string
      }
      create_planned_activity: {
        Args: {
          _activity_type: string
          _distance_km?: number
          _duration_seconds?: number
          _note?: string
          _planned_date: string
          _planned_time?: string
          _request_id: string
          _training_plan_day_id?: string
          _workout_source_type?: string
          _workout_template_id?: string
        }
        Returns: string
      }
      create_workout_template: {
        Args: { _request_id?: string; _title: string }
        Returns: string
      }
      deactivate_public_goal: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      decline_challenge_invitation: {
        Args: { _caller: string; _invitation: string }
        Returns: boolean
      }
      decline_community_friend_request: {
        Args: { _request_id: string; _user: string }
        Returns: undefined
      }
      delete_bulk_meal_preset: { Args: { _meal: string }; Returns: boolean }
      delete_bulk_nutrition_entry:
        | { Args: { _entry: string }; Returns: boolean }
        | { Args: { _entry: string; _local_today: string }; Returns: boolean }
      delete_bulk_training_plan: {
        Args: { _plan_id: string }
        Returns: boolean
      }
      delete_completed_bulk_training_session: {
        Args: { _session: string }
        Returns: boolean
      }
      delete_legacy_bulk_workout: { Args: { _day: string }; Returns: boolean }
      delete_planned_activity: { Args: { _id: string }; Returns: boolean }
      delete_workout_template: {
        Args: { _template_id: string }
        Returns: boolean
      }
      detach_challenge_push_device: {
        Args: { _subscription: string; _user: string }
        Returns: undefined
      }
      disable_challenge_push: { Args: { _caller: string }; Returns: undefined }
      discard_bulk_training_session: {
        Args: { _session: string }
        Returns: boolean
      }
      duplicate_bulk_meal_preset: { Args: { _meal: string }; Returns: string }
      duplicate_bulk_training_plan: {
        Args: { _plan_id: string; _request_id?: string }
        Returns: string
      }
      duplicate_workout_template: {
        Args: { _request_id?: string; _template_id: string }
        Returns: string
      }
      ensure_bulk_profile: { Args: { _caller: string }; Returns: string }
      finalize_challenge: {
        Args: { _c: string; _caller: string }
        Returns: number
      }
      finish_bulk_training_session: {
        Args: { _confirm_incomplete?: boolean; _session: string }
        Returns: string
      }
      finish_challenge_evidence_cleanup: {
        Args: { _activity: string; _lease: string; _succeeded: boolean }
        Returns: boolean
      }
      get_community_activity_event: {
        Args: { _event: string }
        Returns: {
          activity_date: string
          actor_user_id: string
          duration_seconds: number
          event_type: string
          flame_count: number
          has_flame: boolean
          id: string
          occurred_at: string
          published_at: string
          username: string
        }[]
      }
      get_community_activity_event_v2: {
        Args: { _event: string }
        Returns: {
          activity_date: string
          actor_user_id: string
          distance_km: number
          duration_seconds: number
          event_type: string
          flame_count: number
          has_flame: boolean
          id: string
          occurred_at: string
          pace_seconds_per_km: number
          published_at: string
          speed_kmh: number
          username: string
        }[]
      }
      get_community_activity_event_v3: {
        Args: { _event: string }
        Returns: Json
      }
      get_community_profile: {
        Args: { _user: string }
        Returns: {
          relationship_state: string
          request_id: string
          user_id: string
          username: string
        }[]
      }
      instantiate_bulk_training_plan: {
        Args: { _plan_type: string; _request_id?: string; _template_id: string }
        Returns: string
      }
      is_bulk_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      link_planned_activity_challenge_activity: {
        Args: { _activity: string; _id: string }
        Returns: boolean
      }
      link_planned_activity_session: {
        Args: { _id: string; _session: string }
        Returns: boolean
      }
      list_community_activity_events: {
        Args: {
          _before_id?: string
          _before_published_at?: string
          _limit?: number
        }
        Returns: Json
      }
      list_community_activity_events_v2: {
        Args: {
          _before_id?: string
          _before_published_at?: string
          _limit?: number
        }
        Returns: Json
      }
      list_community_activity_events_v3: {
        Args: {
          _before_id?: string
          _before_published_at?: string
          _include_recognition?: boolean
          _include_run_ride?: boolean
          _limit?: number
        }
        Returns: Json
      }
      list_community_people: {
        Args: { _after?: string; _kind: string }
        Returns: Json
      }
      list_my_challenge_invitations: {
        Args: { _caller: string }
        Returns: {
          challenge_id: string
          challenge_name: string
          duration_weeks: number
          expires_at: string
          invitation_id: string
          inviter_username: string
          legacy_photo_owed: boolean
          penalty_high_custom: string
          penalty_high_eur: number
          penalty_low_custom: string
          penalty_low_eur: number
          penalty_medium_custom: string
          penalty_medium_eur: number
          penalty_mode: string
          start_date: string
          timezone: string
          travel_pause_enabled: boolean
          travel_pause_home_countries: string[]
          weekly_target_km: number
        }[]
      }
      list_my_community_recognition_status: {
        Args: { _challenge: string }
        Returns: Json
      }
      log_bulk_meal_preset:
        | {
            Args: { _log_date: string; _preset: string; _request_id: string }
            Returns: string
          }
        | {
            Args: {
              _category?: string
              _local_today: string
              _log_date: string
              _preset: string
              _request_id: string
              _timezone?: string
            }
            Returns: string
          }
      mark_account_notification_read: {
        Args: { _notification: string }
        Returns: boolean
      }
      move_bulk_meal_preset: {
        Args: { _direction: number; _meal: string }
        Returns: boolean
      }
      penalty_for:
        | { Args: { _km: number; _target: number }; Returns: number }
        | {
            Args: {
              _high: number
              _km: number
              _low: number
              _medium: number
              _target: number
            }
            Returns: number
          }
      planner_upcoming: {
        Args: { _from: string; _limit?: number; _profile: string }
        Returns: {
          activity_type: string
          bulk_profile_id: string
          challenge_activity_id: string | null
          created_at: string
          exercise_count_snapshot: number | null
          id: string
          note: string | null
          planned_date: string
          planned_distance_km: number | null
          planned_duration_seconds: number | null
          planned_time: string | null
          training_plan_day_id: string | null
          updated_at: string
          workout_name_snapshot: string | null
          workout_session_id: string | null
          workout_source_type: string | null
          workout_template_id: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "planned_activities"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      preview_challenge_invitation: {
        Args: { _caller: string; _email: string; _token: string }
        Returns: {
          challenge_id: string
          challenge_name: string
          duration_weeks: number
          legacy_photo_owed: boolean
          penalty_high_custom: string
          penalty_high_eur: number
          penalty_low_custom: string
          penalty_low_eur: number
          penalty_medium_custom: string
          penalty_medium_eur: number
          penalty_mode: string
          travel_pause_enabled: boolean
          travel_pause_home_countries: string[]
          weekly_target_km: number
        }[]
      }
      preview_community_recognition: {
        Args: {
          _challenge: string
          _code: string
          _disclosure?: string
          _timezone: string
        }
        Returns: Json
      }
      publish_community_recognition: {
        Args: { _intent: string; _request: string }
        Returns: Json
      }
      recompute_streak: { Args: { _timezone: string }; Returns: Json }
      refresh_active_bulk_training_bodyweight: {
        Args: { _profile: string }
        Returns: number
      }
      register_challenge_push_device: {
        Args: {
          _activate: boolean
          _external_id: string
          _subscription: string
          _user: string
        }
        Returns: boolean
      }
      register_challenge_push_device_fenced: {
        Args: {
          _external_id: string
          _generation: string
          _mode: string
          _observed_owner: string
          _subscription: string
          _user: string
        }
        Returns: string
      }
      related_profiles: {
        Args: { _caller: string }
        Returns: {
          display_name: string
          email: string
          id: string
        }[]
      }
      remove_bulk_training_session_set: {
        Args: { _session: string; _set: string }
        Returns: boolean
      }
      remove_community_friend: {
        Args: { _request_id: string; _user: string }
        Returns: undefined
      }
      repeat_completed_bulk_training_session: {
        Args: { _session: string; _workout_date: string }
        Returns: string
      }
      repeat_legacy_bulk_workout: {
        Args: { _day: string; _workout_date: string }
        Returns: string
      }
      request_challenge_week_exception: {
        Args: {
          _challenge: string
          _evidence_path?: string
          _kind: string
          _note?: string
          _request_id?: string
          _week: number
        }
        Returns: string
      }
      reschedule_planned_activity: {
        Args: { _id: string; _planned_date: string; _planned_time?: string }
        Returns: string
      }
      review_challenge_week_exception: {
        Args: { _adjustment: string; _approve: boolean }
        Returns: Json
      }
      safe_uuid: { Args: { _t: string }; Returns: string }
      save_bulk_targets_for_local_day: {
        Args: { _profile: string; _targets: Json; _timezone: string }
        Returns: string
      }
      save_bulk_training_plan: {
        Args: {
          _days: Json
          _expected_updated_at: string
          _name: string
          _plan: string
        }
        Returns: string
      }
      save_bulk_training_session_set: {
        Args: {
          _bilateral_reps: number
          _bilateral_weight: number
          _left_reps: number
          _left_weight: number
          _right_reps: number
          _right_weight: number
          _session: string
          _set: string
        }
        Returns: string
      }
      save_bulk_training_session_set_details: {
        Args: {
          _bilateral_reps: number
          _bilateral_weight: number
          _left_reps: number
          _left_weight: number
          _right_reps: number
          _right_weight: number
          _rpe: number
          _session: string
          _set: string
          _set_type: string
        }
        Returns: string
      }
      save_bulk_weight_for_local_day: {
        Args: {
          _log_date: string
          _note: string
          _profile: string
          _timezone: string
          _weight_kg: number
        }
        Returns: undefined
      }
      save_workout_template_exercises: {
        Args: {
          _exercises: Json
          _expected_updated_at: string
          _template: string
          _title: string
        }
        Returns: string
      }
      search_challenge_invite_users: {
        Args: { _caller: string; _challenge: string; _query: string }
        Returns: {
          username: string
        }[]
      }
      search_community_people: {
        Args: { _query: string }
        Returns: {
          relationship_state: string
          request_id: string
          user_id: string
          username: string
        }[]
      }
      send_challenge_username_invitation: {
        Args: { _caller: string; _challenge: string; _invited_username: string }
        Returns: string
      }
      send_community_friend_request: {
        Args: { _request_id: string; _user: string }
        Returns: undefined
      }
      set_account_notification_preference: {
        Args: { _category: string; _enabled: boolean; _expected_user: string }
        Returns: undefined
      }
      set_account_username: {
        Args: {
          _caller: string
          _complete_onboarding: boolean
          _username: string
        }
        Returns: string
      }
      set_bulk_editor: {
        Args: {
          _bulk: string
          _caller: string
          _editor: boolean
          _user: string
        }
        Returns: undefined
      }
      set_bulk_meal_preset_quick_add_visibility: {
        Args: { _meal: string; _visible: boolean }
        Returns: boolean
      }
      set_challenge_push_account_enabled: {
        Args: {
          _enabled: boolean
          _expected_generation?: string
          _expected_user: string
        }
        Returns: undefined
      }
      set_challenge_week_target: {
        Args: {
          _caller: string
          _challenge: string
          _target: number
          _week: number
        }
        Returns: number
      }
      set_community_flame: {
        Args: { _enabled: boolean; _event: string }
        Returns: boolean
      }
      start_bulk_training_session: {
        Args: { _plan_day: string }
        Returns: string
      }
      start_bulk_training_session_for_date: {
        Args: { _plan_day: string; _workout_date: string }
        Returns: string
      }
      switch_bulk_training_plan: {
        Args: { _plan_type: string; _template_id: string }
        Returns: string
      }
      switch_to_empty_bulk_training_plan: {
        Args: { _name: string }
        Returns: string
      }
      unblock_community_user: { Args: { _user: string }; Returns: undefined }
      update_bulk_meal_preset: {
        Args: {
          _calories: number
          _carbs: number
          _description: string
          _expected_updated_at: string
          _fat: number
          _ingredients?: Json
          _meal: string
          _name: string
          _protein: number
        }
        Returns: string
      }
      update_bulk_nutrition_entry:
        | {
            Args: {
              _calories: number
              _carbs: number
              _category?: string
              _entry: string
              _expected_updated_at: string
              _fat: number
              _local_today: string
              _name: string
              _note?: string
              _protein: number
              _timezone?: string
            }
            Returns: string
          }
        | {
            Args: {
              _calories: number
              _carbs: number
              _entry: string
              _expected_updated_at: string
              _fat: number
              _name: string
              _note?: string
              _protein: number
            }
            Returns: string
          }
      update_planned_activity: {
        Args: {
          _distance_km?: number
          _duration_seconds?: number
          _expected_updated_at: string
          _id: string
          _note?: string
          _planned_date: string
          _planned_time?: string
          _training_plan_day_id?: string
          _workout_source_type?: string
          _workout_template_id?: string
        }
        Returns: string
      }
      username_available: {
        Args: { _caller: string; _username: string }
        Returns: boolean
      }
      withdraw_community_recognition: {
        Args: { _event: string; _request: string }
        Returns: Json
      }
    }
    Enums: {
      activity_kind: "run" | "cycle"
      bulk_role: "owner" | "viewer" | "editor"
      challenge_status: "draft" | "active" | "completed"
      payment_status: "unpaid" | "marked_paid" | "confirmed_paid" | "cancelled"
      streak_leg_state: "pending" | "completed" | "missed" | "paused"
      streak_ring_state: "inactive" | "open" | "closed" | "skipped"
      streak_week_result:
        | "open"
        | "kept"
        | "missed"
        | "paused"
        | "free"
        | "none"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      activity_kind: ["run", "cycle"],
      bulk_role: ["owner", "viewer", "editor"],
      challenge_status: ["draft", "active", "completed"],
      payment_status: ["unpaid", "marked_paid", "confirmed_paid", "cancelled"],
      streak_leg_state: ["pending", "completed", "missed", "paused"],
      streak_ring_state: ["inactive", "open", "closed", "skipped"],
      streak_week_result: ["open", "kept", "missed", "paused", "free", "none"],
    },
  },
} as const
